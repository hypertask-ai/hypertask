import { downloadWithoutBrotli } from "@/lib/net/downloadWithoutBrotli";
import { reportError } from "@/lib/errors/reportError";
import { NextRequest, NextResponse } from "next/server";
import { generateText } from "ai";
import { z } from "zod";

import {
  createPromptForTiptapForwardSlash,
  errorMessage,
  normalizeTiptapOutput,
  selectTiptapModel,
  SSE_HEADERS,
} from "@/app/api/ai/_lib/editorAi";
import { getProjectTeamProviderContext } from "@/app/api/ai/_lib/providerGate";
import { isAiFeatureEnabled } from "@/lib/systemModelLadder";
import {
  normalizeDictationTranscriptForSse,
} from "@/lib/dictationSse";
import { getSessionUser } from "@/lib/auth/getSessionUser";
import { isGuestUserId } from "@/lib/demo/guestGuard";
import {
  resolveDictationLanguage,
  resolveDictationProvider,
} from "@/lib/dictationProvider";
import prisma from "@/lib/prisma";
import {
  DictationAudioTooLargeError,
  MAX_DICTATION_AUDIO_BYTES,
  transcribeAudioFile,
} from "@/lib/services/dictation/transcriptionProviders";
import { warnIfAllowanceRefused } from "@/app/api/ai/_lib/allowanceRefusal";
import type { UserId, TeamId, ProjectId } from "@/lib/ids";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const audioTranscriptRequestSchema = z.object({
  audioFile: z.string().min(1),
  improve: z.boolean().optional().default(false),
  projectId: z.coerce.number().int().positive().nullable().optional(),
});

function parseAudioDataUrl(audioFile: string) {
  const base64Audio = audioFile.includes("base64,")
    ? audioFile.split("base64,")[1]
    : audioFile;
  const mediaTypeMatch = /^data:([^;,]+)[;,]/i.exec(audioFile);
  return {
    mediaType: mediaTypeMatch?.[1] || "audio/webm",
    base64: base64Audio.trim().replace(/\n/g, "").replace(/ /g, ""),
  };
}

function settledValue<T>(result: PromiseSettledResult<T>): T {
  if (result.status === "rejected") throw result.reason;
  return result.value;
}

async function transcribeAudio(
  audioFile: string,
  context: { settings: unknown; teamId: TeamId | null; userId: UserId; projectId: ProjectId; dictationLanguage?: string | null },
) {
  const { mediaType, base64 } = parseAudioDataUrl(audioFile);
  const bytes = Buffer.from(base64, "base64");
  const file = new File([bytes], "audio.webm", { type: mediaType });

  const provider = resolveDictationProvider(context.settings);
  const tags: string[] = [];
  if (context.teamId) tags.push(`team:${context.teamId}`);
  if (context.userId) tags.push(`user:${context.userId}`);

  const language = resolveDictationLanguage(context.dictationLanguage);

  return transcribeAudioFile(provider, file, {
    language, tags,
    usage: { userId: context.userId, teamId: context.teamId, projectId: context.projectId },
  });
}

async function improveTranscript(
  transcript: string,
  lookup?: {
    projectId?: ProjectId | null;
    userId?: UserId;
    teamContext?: { teamId: TeamId | null; settings: unknown };
  }
) {
  const selected = await selectTiptapModel(lookup);
  const { text } = await generateText({
    experimental_download: downloadWithoutBrotli,
    model: selected.model,
    instructions: createPromptForTiptapForwardSlash(
      "ImproveReadability",
      transcript,
    ),
    prompt: `Follow the provided instructions for the following content: ${transcript}`,
    maxRetries: 2,
    providerOptions: selected.providerOptions,
    ...selected.settings,
  });
  return normalizeTiptapOutput(transcript, text);
}

export async function POST(request: NextRequest) {
  const session = await getSessionUser(request.headers);
  if (!session) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  const [guestResult, jsonResult] = await Promise.allSettled([
    isGuestUserId(session.userId as UserId),
    request.json().catch((error: unknown) => {
      console.warn("[ai/audio-transcript] request body is not valid JSON", error instanceof Error ? error.name : "unknown");
      return null;
    }),
  ]);
  if (settledValue(guestResult)) {
    return NextResponse.json(
      { error: "Dictation is not available on demo boards" },
      { status: 403 },
    );
  }

  let body: z.infer<typeof audioTranscriptRequestSchema>;
  try {
    body = audioTranscriptRequestSchema.parse(settledValue(jsonResult));
  } catch (error) {
    return NextResponse.json(
      { error: `Invalid request: ${errorMessage(error)}` },
      { status: 400 }
    );
  }

  const parsedAudio = parseAudioDataUrl(body.audioFile);
  if (Buffer.byteLength(parsedAudio.base64, "base64") > MAX_DICTATION_AUDIO_BYTES) {
    return NextResponse.json(
      { error: "Audio is too large. Record a shorter message and try again." },
      { status: 413 },
    );
  }
  if (!body.projectId) {
    return NextResponse.json({ error: "A board is required" }, { status: 400 });
  }

  try {
    const sessionUserId = session.userId;
    const loadDictationLanguage = async () => {
      const prefs = await prisma.userSetting.findUnique({
        where: { userId: sessionUserId },
        select: { dictationLanguage: true },
      }).catch((error: unknown) => {
        console.warn("[ai/audio-transcript] dictation language lookup failed", error instanceof Error ? error.name : "unknown");
        return null;
      });
      return prefs?.dictationLanguage;
    };
    const [teamContextResult, dictationLanguageResult] = await Promise.allSettled([
      getProjectTeamProviderContext(body.projectId as ProjectId, session.userId as UserId),
      loadDictationLanguage(),
    ]);
    const teamContext = settledValue(teamContextResult) as { projectId: ProjectId | null; teamId: TeamId | null; settings: unknown };
    if (teamContext.projectId !== body.projectId) {
      return NextResponse.json({ error: "Board not found" }, { status: 404 });
    }
    if (!isAiFeatureEnabled("dictation", teamContext.settings)) {
      return NextResponse.json(
        { error: "This AI feature is turned off for your team" },
        { status: 403 },
      );
    }

    const transcript = await transcribeAudio(body.audioFile, {
      settings: teamContext.settings,
      teamId: teamContext.teamId,
      userId: session.userId as UserId,
      projectId: body.projectId as ProjectId,
      dictationLanguage: settledValue(dictationLanguageResult),
    });

    if (body.improve) {
      const responseHtml = await improveTranscript(transcript, {
        projectId: body.projectId as ProjectId,
        userId: session.userId as UserId,
        teamContext,
      });
      return NextResponse.json({ response_html: responseHtml }, { status: 200 });
    }

    const encoder = new TextEncoder();
    const stream = new ReadableStream<Uint8Array>({
      async start(controller) {
        try {
          const normalized = normalizeDictationTranscriptForSse(transcript);
          controller.enqueue(encoder.encode(`data: ${normalized}\n\n`));
        } catch (error) {
          await reportError({
            message: "AI request failed",
            url: "/api/ai/audio-transcript",
            source: "handled",
            fingerprintKey: "ai-request:/api/ai/audio-transcript:stream",
            extra: { stage: "stream" },
          });
          controller.enqueue(
            encoder.encode(
              `event: error\ndata: ${JSON.stringify({ content: errorMessage(error) })}\n\n`,
            ),
          );
        } finally {
          controller.close();
        }
      },
    });

    return new Response(stream, { headers: SSE_HEADERS });
  } catch (error) {
    if (error instanceof DictationAudioTooLargeError) {
      return NextResponse.json({ error: error.message }, { status: 413 });
    }
    const allowanceMessage = warnIfAllowanceRefused(error, "ai/audio-transcript");
    if (allowanceMessage) return NextResponse.json({ error: allowanceMessage }, { status: 429 });
    await reportError({
      message: "AI request failed",
      url: "/api/ai/audio-transcript",
      source: "handled",
      fingerprintKey: "ai-request:/api/ai/audio-transcript:request",
      extra: { stage: "request" },
    });
    console.error("[ai/audio-transcript] error");
    if (body.improve) {
      return NextResponse.json({ error: String(errorMessage(error)) }, { status: 500 });
    }
    return NextResponse.json({ error: String(errorMessage(error)) }, { status: 500 });
  }
}

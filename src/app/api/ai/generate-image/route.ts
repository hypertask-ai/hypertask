import { downloadWithoutBrotli } from "@/lib/net/downloadWithoutBrotli";
import { reportError } from "@/lib/errors/reportError";
import { NextRequest, NextResponse } from "next/server";
import { generateImage, generateText } from "ai";

import {
  errorMessage,
  getCurrentUserFromCookies,
} from "@/app/api/ai/_lib/editorAi";
import {
  configureAiModelUsage,
  gatewayProviderOptionsForModel,
  resolveGatewayImageModel,
  resolveGatewayModel,
} from "@/app/api/ai/_lib/modelProvider";
import { logAiUsage } from "@/app/api/ai/_lib/aiUsage";
import type { ProjectId, TaskId, TeamId, UserId } from "@/lib/ids";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type ImageUsageTags = {
  teamId?: TeamId | string | null;
  projectId?: ProjectId | number | null;
  userId?: UserId | number | null;
  taskId?: TaskId | number | null;
};

export async function POST(request: NextRequest) {
  const cookieUser = await getCurrentUserFromCookies();
  if (!cookieUser?.id) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  try {
    return NextResponse.json({ error: "Image generation is no longer available" }, { status: 404 });
  } catch (error) {
    await reportError({
      message: "AI request failed",
      url: "/api/ai/generate-image",
      source: "handled",
      fingerprintKey: "ai-request:/api/ai/generate-image:request",
      extra: { stage: "request" },
    });
    console.error("[ai/generate-image] error:");
    return NextResponse.json(
      { error: errorMessage(error) },
      { status: 500 }
    );
  }
}

async function generateWithLanguageModel(
  modelId: string,
  prompt: string,
  gatewayApiKey: string | undefined,
  tags: ImageUsageTags
) {
  const model = resolveGatewayModel(modelId, gatewayApiKey);
  configureAiModelUsage(model, { taskId: tags.taskId });
  const result = await generateText({
    experimental_download: downloadWithoutBrotli,
    model,
    prompt,
    maxRetries: 2,
    providerOptions: gatewayProviderOptionsForModel(
      model,
      "generate-image",
      tags
    ),
  });
  const image = result.files.find((file) => file.mediaType.startsWith("image/"));
  if (!image) throw new Error("Image model returned no image");
  return image;
}

async function generateWithImageModel(
  modelId: string,
  prompt: string,
  gatewayApiKey: string | undefined,
  tags: ImageUsageTags
) {
  const model = resolveGatewayImageModel(modelId, gatewayApiKey);
  const startedAt = Date.now();
  let result: Awaited<ReturnType<typeof generateImage>> | undefined;
  try {
    result = await generateImage({
      model,
      prompt,
      n: 1,
      maxRetries: 2,
      providerOptions: gatewayProviderOptionsForModel(model, "generate-image", tags),
    });
    return result.image;
  } finally {
    await logAiUsage({
      ...tags,
      userId: tags.userId ?? null,
      provider: "gateway",
      model: modelId,
      feature: "generate-image",
      outcome: result ? "ok" : "failed",
      inputTokens: result?.usage?.inputTokens,
      outputTokens: result?.usage?.outputTokens,
      totalTokens: result?.usage?.totalTokens,
      costUsd: null,
      latencyMs: Date.now() - startedAt,
    });
  }
}

function extensionForMediaType(mediaType: string) {
  if (mediaType.includes("jpeg") || mediaType.includes("jpg")) return "jpg";
  if (mediaType.includes("webp")) return "webp";
  if (mediaType.includes("gif")) return "gif";
  return "png";
}

function escapeHtml(value: string) {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#x27;");
}

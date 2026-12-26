import { NextRequest, NextResponse } from "next/server";
import { LogType, Status } from "@prisma/client";
import { z } from "zod";

import { getCurrentUserFromCookies } from "@/app/api/ai/_lib/editorAi";
import createLog from "@/utils/controllers/logs/createLog";

export const runtime = "nodejs";

const AI_TOOLS = [
  "claude",
  "claude-code",
  "codex",
  "cursor",
  "vscode",
  "chatgpt",
  "builtin",
] as const;

const aiChoiceBodySchema = z.object({ tool: z.enum(AI_TOOLS) });

export async function POST(request: NextRequest) {
  try {
    const user = await getCurrentUserFromCookies();
    if (typeof user?.id !== "number") {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    const parsed = aiChoiceBodySchema.safeParse(
      await request.json().catch((error: unknown) => {
        console.warn("[users/onboarding-ai-choice] Could not parse request body", error instanceof Error ? error.message : String(error));
        return null;
      }),
    );
    if (!parsed.success) {
      return NextResponse.json(
        { error: "Invalid AI tool" },
        { status: 400 },
      );
    }

    await createLog({
      log: `onboarding_ai_choice:${parsed.data.tool}`,
      type: LogType.Signup,
      status: Status.Normal,
      LoggedById: user.id,
    });

    return NextResponse.json({ success: true });
  } catch (error) {
    console.error("POST [users/onboarding-ai-choice] failed:", error);
    return NextResponse.json(
      { error: "Internal server error" },
      { status: 500 },
    );
  }
}

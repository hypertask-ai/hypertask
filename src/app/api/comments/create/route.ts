import { parseCommentKind } from '@/lib/mcp/operations/comments/agentChatterRouting'
import { AGENT_LOG_NOTE, AGENT_LOG_NO_TEXT, AGENT_LOG_UNAVAILABLE, agentLogText, writeAgentLogEntry } from '@/lib/mcp/operations/comments/agentLog'
import { AgentWritingError, agentWritingDetails } from '@/lib/agents/writing'
import { inlineAgentImagesForUser } from "@/lib/media/inlineAgentImages.server";
import { withAgentScopeRequest, prepareAgentScope } from "@/lib/auth/agentScope";
import { NextResponse } from "next/server";
import { z } from "zod";
import { appTaskWriteHandlers } from "@/lib/api/task-writes/appRoute";
import { createCommentService } from "@/utils/controllers/comments/createCommentService";
import { broadcastTaskComment } from "@/lib/realtime/server";
import prisma from "@/lib/prisma";
import { getSessionUser } from "@/lib/auth/getSessionUser";

export const runtime = "nodejs";

const idSchema = z.union([z.number(), z.string()]).nullish();

const bodySchema = z.object({
  text: z.string().nullish(),
  creatorId: idSchema,
  taskId: idSchema,
  ownerId: idSchema,
  agentId: z.string().nullish(),
  kind: z.unknown().optional(),
  inline_images: z.unknown().optional(),
});

function settledValue<T>(result: PromiseSettledResult<T>): T {
  if (result.status === "rejected") throw result.reason;
  return result.value;
}

export const { GET, HEAD, POST, PUT, PATCH, DELETE, OPTIONS } = appTaskWriteHandlers({
  POST: async () => (request, authenticated) => withAgentScopeRequest(request, async () => {
    const session = authenticated ?? (await getSessionUser(request.headers));
    if (!session) {
      return NextResponse.json({ message: "Unauthorized" }, { status: 401 });
    }
    const loadScope = async () => prepareAgentScope(session.userId, session.agentId);
    const findUser = async () => prisma.user.findUnique({
      where: { id: session.userId },
      select: { id: true, displayName: true, email: true, photoURL: true },
    });
    const [scopeResult, userResult] = await Promise.allSettled([loadScope(), findUser()]);
    settledValue(scopeResult);
    const currentUser = settledValue(userResult);
    if (!currentUser) {
      return NextResponse.json({ message: "Unauthorized" }, { status: 401 });
    }
    try {
      const parsed = bodySchema.safeParse(await request.json());
      if (!parsed.success) return NextResponse.json({ message: "Bad request" }, { status: 400 });
      const { text, creatorId, taskId: rawTaskId, ownerId, agentId } = parsed.data;
      await prepareAgentScope(session.userId, agentId);

      if (Number(creatorId) !== Number(currentUser.id)) {
        return NextResponse.json({ message: "Forbidden" }, { status: 403 });
      }

      if (!text || !creatorId || !rawTaskId || !ownerId)
        return NextResponse.json({ message: "Bad request" }, { status: 400 });
      const taskId = Number(rawTaskId);

      let kind: ReturnType<typeof parseCommentKind> | undefined = undefined;
      if (agentId) {
        try {
          kind = parseCommentKind(parsed.data.kind);
        } catch (error) {
          return NextResponse.json({ message: error instanceof Error ? error.message : "Invalid comment kind", code: "invalid_field", field: "kind" }, { status: 400 });
        }
      }

      const storedText = agentId
        ? await inlineAgentImagesForUser(text, currentUser.id, { inlineImages: parsed.data.inline_images !== false })
        : text;

      if (agentId && kind === undefined) {
        const note = await agentLogText(storedText);
        if (!note) return NextResponse.json({ message: AGENT_LOG_NO_TEXT, code: "missing_field", field: "text" }, { status: 400 });
        const write = await writeAgentLogEntry({
          principal: {
            userId: currentUser.id,
            agentId,
            teamScope: null,
            displayName: currentUser.displayName?.trim() || 'Hypertask agent',
            source: 'agent',
          },
          taskId,
          text: note,
          idempotencyKey: null,
        });
        if (write.status === 'unreachable') return NextResponse.json({ message: "Task not found or access denied" }, { status: 404 });
        if (write.status === 'failed') return NextResponse.json({ success: false, message: AGENT_LOG_UNAVAILABLE }, { status: 503 });
        return NextResponse.json({ success: true, routedTo: 'log', visibleToPeople: false, notice: AGENT_LOG_NOTE, activity: write.activity });
      }

      const comment = await createCommentService({
        text: storedText,
        kind,
        creatorId: currentUser.id,
        taskId,
        ownerId: Number(ownerId),
        currentUser,
        agentId,
      });

      void broadcastTaskComment(taskId, { originUserId: currentUser.id });

      return NextResponse.json(comment);
    } catch (error) {
      if (error instanceof AgentWritingError) return NextResponse.json({ message: error.message, code: error.code, field: error.field, details: agentWritingDetails(error) }, { status: 400 });
      console.log("🤔 ~ ERROR IN COMMENT CREATION:", error);
      if (error instanceof Error && error.message === "Task not found or access denied") {
        return NextResponse.json({ message: error.message }, { status: 404 });
      }
      return NextResponse.json({ message: "Internal server error" }, { status: 500 });
    }
  }),
});

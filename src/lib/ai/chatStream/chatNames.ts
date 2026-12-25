import type { User } from "@prisma/client";
import { userIdSchema } from "@/lib/ids";
import prisma from "@/lib/prisma";
import { firstMessageChatTitle } from "@/lib/ai/chatNames";

export async function nameChatFromFirstMessage(input: {
  enabled: boolean;
  sessionId?: string | null;
  userId: User["id"];
  message: string;
}): Promise<string | null | undefined> {
  if (!input.enabled || !input.sessionId) return undefined;
  try {
    const userId = userIdSchema.parse(input.userId);
    const session = await prisma.chatSession.findFirst({
      where: { id: input.sessionId, userId },
      select: { title: true, taskId: true, projectId: true },
    });
    if (!session) return undefined;
    const [task, project] = await Promise.all([
      session.taskId ? prisma.task.findFirst({ where: { id: session.taskId }, select: { title: true } }) : null,
      session.projectId ? prisma.project.findFirst({ where: { id: session.projectId }, select: { name: true, title: true } }) : null,
    ]);
    const context = { taskTitle: task?.title, boardName: project?.title || project?.name };
    const next = firstMessageChatTitle(session.title, input.message, context);
    if (!next) return null;
    const written = await prisma.chatSession.updateMany({
      where: { id: input.sessionId, userId, title: session.title },
      data: { title: next },
    });
    return written.count > 0 ? next : null;
  } catch (error) {
    console.error("[ai/chat/stream] first-message chat name failed", error);
    return undefined;
  }
}

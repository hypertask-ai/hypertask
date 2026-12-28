import type { AgentTokenTeamScope } from '@/lib/mcp/auth/types';
import prisma from "@/lib/prisma";
import type { AgentId, TaskId, UserId } from "@/lib/ids";
import { assertAgentAssignmentChangeAllowed } from "@/lib/mcp/tasks/agentMutationFence";
import type { Prisma } from "@prisma/client";
import { normalizeBlockHtml } from "@/lib/mcp/normalizeBlockHtml";

interface IParams {
  taskId: number;
  creatorId: number;
  content?: string;
  previousContent?: string | null;
  agentId?: string | null;
  teamScope?: AgentTokenTeamScope | null;
  actingUserId: number;
}

const TASK_DESCRIPTION_VERSION_LOCK_CLASS = 1_213_482_070;

function stripHtml(html: string): string {
  return html
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/\s+/g, " ")
    .trim();
}

const upsertTaskDescription = async (
  data: IParams,
  transaction?: Prisma.TransactionClient
) => {
  const { taskId, creatorId, content: inputContent = "", agentId, actingUserId } = data;
  const content = normalizeBlockHtml(inputContent);

  const upsert = async (tx: Prisma.TransactionClient) => {
    await assertAgentAssignmentChangeAllowed(
      tx,
      taskId as TaskId,
      agentId as AgentId | null | undefined,
      actingUserId as UserId,
      { teamScope: data.teamScope },
    );
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(${TASK_DESCRIPTION_VERSION_LOCK_CLASS}::int, ${taskId}::int)`;
    const [existing, priorVersions] = await Promise.all([
      tx.description.findUnique({
        where: { taskId },
        select: { content: true },
      }),
      typeof tx.docVersion?.count === "function"
        ? tx.docVersion.count({
            where: { entityType: "task_description", entityId: taskId },
          })
        : Promise.resolve(0),
    ]);

    const oldContent = existing?.content ?? data.previousContent ?? "";
    if (existing && oldContent !== content) {
      const [, updated] = await Promise.all([
        tx.docVersion.create({
          data: {
            entityType: "task_description",
            entityId: taskId,
            version: priorVersions + 1,
            contentHtml: oldContent,
            contentText: stripHtml(oldContent),
            authorId: actingUserId,
            agentId: agentId ?? null,
          },
        }),
        tx.description.upsert({
          where: { taskId },
          update: { content },
          create: { content, taskId, creatorId, agentId },
        }),
      ]);
      return updated;
    }

    return tx.description.upsert({
      where: { taskId },
      update: { content },
      create: { content, taskId, creatorId, agentId },
    });
  };

  return transaction ? upsert(transaction) : prisma.$transaction(upsert);
};

export default upsertTaskDescription;

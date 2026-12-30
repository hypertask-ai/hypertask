import { NextRequest, NextResponse } from "next/server";
import type { Prisma } from "@prisma/client";
import { waitUntil } from "@vercel/functions";

import type { TeamId } from "@/lib/ids";
import prisma from "@/lib/prisma";
import {
  isCreateTaskMention,
  isGeneralChatEvent,
  isHumanChannelMessage,
  routeSlackEvent,
  type SlackEvent,
} from "@/lib/slack/eventRouting";
import {
  extractSlackTaskReferences,
  filterSlackTaskIdsForTeam,
  hasSlackTaskReferences,
  type SlackTaskReferences,
} from "@/lib/slack/references";
import { latestSlackTs } from "@/lib/slack/idle";
import { claimSlackActionCapacity } from "@/lib/slack/rateLimit";
import { saveSlackAssistantContext } from "@/lib/slack/assistant";
import { verifySlackSignature } from "@/lib/slack/signature";
import { claimSlackEventOnce } from "@/lib/slack/taskCreateIntent";
import { deleteSlackInstallForRevocation } from "@/lib/slack/uninstall";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export const maxDuration = 300;

type SlackEventEnvelope = {
  authorizations?: Array<{ team_id?: string }>;
  challenge?: string;
  event?: SlackEvent;
  event_id?: string;
  event_time?: number;
  team_id?: string;
  type?: string;
};

const watchedThreadSelect = {
  id: true,
  matchedTaskIds: true,
  lastMessageTs: true,
} satisfies Prisma.SlackWatchedThreadSelect;

type WatchedThreadRow = Prisma.SlackWatchedThreadGetPayload<{
  select: typeof watchedThreadSelect;
}>;

export async function POST(request: NextRequest) {
  const rawBody = await request.text();
  if (
    !verifySlackSignature(
      rawBody,
      request.headers.get("x-slack-signature"),
      request.headers.get("x-slack-request-timestamp"),
      process.env.SLACK_SIGNING_SECRET,
    )
  ) {
    return NextResponse.json({ error: "Invalid signature" }, { status: 401 });
  }

  let payload: SlackEventEnvelope;
  try {
    payload = JSON.parse(rawBody) as SlackEventEnvelope;
  } catch {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
  }

  if (payload.type === "url_verification") {
    return NextResponse.json({ challenge: payload.challenge ?? "" });
  }
  if (payload.type !== "event_callback") {
    return NextResponse.json({ ok: true });
  }

  if (
    payload.event?.type === "app_uninstalled" ||
    payload.event?.type === "tokens_revoked"
  ) {
    const result = await deleteSlackInstallForRevocation(prisma, payload);
    console.info(
      "Slack revocation handled",
      payload.team_id,
      payload.event.type,
      result,
    );
    if (
      result === "skipped_undecryptable" ||
      result === "skipped_missing_timestamp"
    ) {
      return NextResponse.json({ error: result }, { status: 500 });
    }
    return NextResponse.json({ ok: true });
  }

  const slackTeamId =
    payload.team_id ?? payload.authorizations?.find((auth) => auth.team_id)?.team_id;
  if (!slackTeamId) return NextResponse.json({ ok: true });

  const eventRoute = routeSlackEvent(payload.event, true);
  if (
    eventRoute === "create_task" || eventRoute === "general_chat" ||
    eventRoute === "assistant_welcome" || eventRoute === "assistant_context"
  ) {
    const eventId = payload.event_id?.trim();
    if (!eventId || !(await claimSlackEventOnce(prisma, eventId))) {
      return NextResponse.json({ ok: true });
    }
    const event = payload.event!;
    waitUntil(
      (async () => {
        const capacityAllowed = isGeneralChatEvent(event)
          ? await claimSlackActionCapacity(slackTeamId, event.user)
          : undefined;
        const route = routeSlackEvent(event, capacityAllowed !== false);
        if (route === "create_task" && isCreateTaskMention(event)) {
          const { createSlackTaskFromThread } = await import("@/lib/slack/taskCreate");
          await createSlackTaskFromThread({
            channelId: event.channel,
            slackTeamId,
            slackUserId: event.user,
            threadTs: event.thread_ts ?? event.ts,
          }, capacityAllowed);
        } else if (route === "general_chat" && isGeneralChatEvent(event)) {
          const { handleSlackChat } = await import("@/lib/slack/chat");
          await handleSlackChat({
            channelId: event.channel,
            channelType: event.channel_type,
            slackTeamId,
            slackUserId: event.user,
            text: event.text,
            threadTs: event.thread_ts ?? event.ts,
          }, capacityAllowed);
        } else if (route === "assistant_welcome") {
          const thread = event.assistant_thread!;
          const { postSlackAssistantWelcome } = await import("@/lib/slack/chat");
          await postSlackAssistantWelcome({
            channelId: thread.channel_id!,
            slackTeamId,
            threadTs: thread.thread_ts!,
            assistantThread: thread,
          });
        } else if (route === "assistant_context") {
          const install = await prisma.slackInstall.findUnique({
            where: { slackTeamId }, select: { id: true },
          });
          if (install) await saveSlackAssistantContext(install.id, slackTeamId, event.assistant_thread!);
        }
      })().catch(() => console.error("Slack conversational event failed")),
    );
    return NextResponse.json({ ok: true });
  }

  if (eventRoute !== "ambient_message" || !isHumanChannelMessage(payload.event)) {
    return NextResponse.json({ ok: true });
  }

  const install = await prisma.slackInstall.findUnique({
    where: { slackTeamId },
    select: { id: true, teamId: true },
  });
  if (!install) return NextResponse.json({ ok: true });

  const event = payload.event;
  const channelId = event.channel;
  const messageTs = event.ts;
  const threadTs = event.thread_ts ?? messageTs;
  const key = {
    installId_channelId_threadTs: {
      installId: install.id,
      channelId,
      threadTs,
    },
  };
  const refs = extractSlackTaskReferences(event.text ?? "");
  const [existing, matchedTaskIds] = await Promise.all([
    prisma.slackWatchedThread.findUnique({ where: key, select: watchedThreadSelect }),
    hasSlackTaskReferences(refs)
      ? findReferencedTaskIds(refs, install.teamId as TeamId)
      : [],
  ]);

  if (!existing && matchedTaskIds.length === 0) {
    return NextResponse.json({ ok: true });
  }

  if (!existing) {
    const created = await prisma.slackWatchedThread.upsert({
      where: key,
      create: {
        installId: install.id,
        channelId,
        threadTs,
        matchedTaskIds: [...new Set(matchedTaskIds)],
        lastMessageTs: messageTs,
      },
      update: {
        matchedTaskIds: { push: matchedTaskIds },
      },
      select: watchedThreadSelect,
    });
    const threadId =
      created && typeof created === "object" && "id" in created
        ? created.id
        : null;
    if (threadId) {
      await mergeWatchedThread(threadId, matchedTaskIds, messageTs, created);
    }
    return NextResponse.json({ ok: true });
  }

  await mergeWatchedThread(existing.id, matchedTaskIds, messageTs, existing);

  return NextResponse.json({ ok: true });
}

async function findReferencedTaskIds(
  refs: SlackTaskReferences,
  teamId: TeamId,
): Promise<number[]> {
  const or: Prisma.TaskWhereInput[] = [];
  if (refs.ticketNumbers.length) {
    or.push({ ticketNumber: { in: refs.ticketNumbers } });
  }
  or.push(
    ...refs.taskUrls.map(({ projectId, uniqueIndex }) => ({
      projectId,
      uniqueIndex,
    })),
  );
  const matches = await prisma.task.findMany({
    where: {
      OR: or,
      status: { not: "Deleted" },
      project: { teamId },
    },
    select: { id: true, project: { select: { teamId: true } } },
    relationLoadStrategy: "join",
  });
  return filterSlackTaskIdsForTeam(
    matches as Array<{ id: number; project: { teamId: TeamId | null } }>,
    teamId,
  );
}

function isWatchedThreadRow(
  row: Partial<WatchedThreadRow> | null | undefined,
): row is WatchedThreadRow {
  return (
    typeof row === "object" &&
    row !== null &&
    typeof row.id === "string" &&
    Array.isArray(row.matchedTaskIds) &&
    typeof row.lastMessageTs === "string"
  );
}

async function mergeWatchedThread(
  threadId: string,
  taskIds: number[],
  messageTs: string,
  initialRow?: Partial<WatchedThreadRow> | null,
) {
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const existing =
      attempt === 0 && isWatchedThreadRow(initialRow)
        ? initialRow
        : await prisma.slackWatchedThread.findUnique({
            where: { id: threadId },
            select: watchedThreadSelect,
          });
    if (!existing) return;
    const matchedTaskIds = [
      ...new Set([...existing.matchedTaskIds, ...taskIds]),
    ];
    const lastMessageTs = latestSlackTs(existing.lastMessageTs, messageTs);
    const unchanged =
      matchedTaskIds.length === existing.matchedTaskIds.length &&
      matchedTaskIds.every((id, index) => id === existing.matchedTaskIds[index]) &&
      lastMessageTs === existing.lastMessageTs;
    if (unchanged) return;
    const updated = await prisma.slackWatchedThread.updateMany({
      where: {
        id: existing.id,
        lastMessageTs: existing.lastMessageTs,
        matchedTaskIds: { equals: existing.matchedTaskIds },
      },
      data: { matchedTaskIds: { set: matchedTaskIds }, lastMessageTs },
    });
    if (updated.count === 1) return;
  }
  throw new Error("Slack watched thread merge did not settle");
}

import { NextResponse } from "next/server";
import { z } from "zod";

import { isFeatureEnabled } from "@/lib/flags";
import { HTPR_8046_ARCHIVE_SAFE_FLAG } from "@/lib/flags/definitions/htpr-8046-archive-safe";
import { HTPR_9045_JEV_INBOX_TRIAGE_FLAG } from "@/lib/flags/definitions/htpr-9045-jev-inbox-triage";
import { getSessionUser } from "@/lib/auth/getSessionUser";
import { JEV_TRIAGE_MAX_ITEMS } from "@/lib/ai/jevInboxTriage";
import { jevInboxTriage } from "@/lib/ai/jevInboxTriageRun";
import {
  evaluateInboxZero,
  jevTriageCandidates,
  loadActiveInboxZeroNotifications, // trufflehog:ignore
  loadInboxZeroDoneTitlesByProject,
  parseInboxZeroRules,
  withoutJevTriage,
} from "@/utils/controllers/notifications/inboxZero";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const inboxZeroRulesSchema = z.object({
  threshold: z.number(),
  categories: z.record(z.string(), z.boolean()),
  keep: z.record(z.string(), z.boolean()),
  safeUpdates: z
    .object({
      taskIds: z.array(z.number()),
      agentOnly: z.boolean(),
    })
    .optional(),
  jevNotificationIds: z.array(z.number()).optional(),
});

export async function POST(request: Request) {
  const session = await getSessionUser(request.headers);
  if (!session) {
    return NextResponse.json({ message: "Unauthorized" }, { status: 401 });
  }

  const parsed = inboxZeroRulesSchema.safeParse(
    await request.json().catch(() => null)
  );
  if (!parsed.success) {
    return NextResponse.json({ message: "Invalid Inbox Zero rules" }, { status: 400 });
  }

  const rules = parseInboxZeroRules(parsed.data);
  if (!rules) {
    return NextResponse.json({ message: "Invalid Inbox Zero rules" }, { status: 400 });
  }
  if (rules.safeUpdates && !(await isFeatureEnabled(HTPR_8046_ARCHIVE_SAFE_FLAG, session.userId))) {
    return NextResponse.json({ message: "Archive safe is unavailable" }, { status: 404 });
  }

  const jevOn = await isFeatureEnabled(HTPR_9045_JEV_INBOX_TRIAGE_FLAG, session.userId);
  const notifications = await loadActiveInboxZeroNotifications(session.userId, undefined, undefined, Boolean(rules.safeUpdates) || jevOn);
  let evaluationRules = jevOn ? rules : withoutJevTriage(rules);
  if (jevOn) {
    const candidates = jevTriageCandidates(notifications, session.userId, rules.keep);
    const { noiseIds } = await jevInboxTriage({ items: candidates.map((candidate) => candidate.item), userId: session.userId });
    const noise = new Set(noiseIds);
    const jevNotificationIds: number[] = [];
    for (const candidate of candidates) if (noise.has(candidate.key) && jevNotificationIds.length + candidate.notificationIds.length <= JEV_TRIAGE_MAX_ITEMS) jevNotificationIds.push(...candidate.notificationIds);
    evaluationRules = { ...rules, jevNotificationIds };
  }
  const doneTitlesByProject = await loadInboxZeroDoneTitlesByProject(notifications);
  const { notificationIds: _notificationIds, ...preview } = evaluateInboxZero(
    notifications,
    session.userId,
    evaluationRules,
    new Date(),
    doneTitlesByProject,
    true
  );

  return NextResponse.json(preview);
}

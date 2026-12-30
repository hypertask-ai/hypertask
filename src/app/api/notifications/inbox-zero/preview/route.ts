import { NextResponse } from "next/server";
import { z } from "zod";

import { isFeatureEnabled } from "@/lib/flags";
import { HTPR_9045_JEV_INBOX_TRIAGE_FLAG } from "@/lib/flags/definitions/htpr-9045-jev-inbox-triage";
import { getSessionUser } from "@/lib/auth/getSessionUser";
import { JEV_TRIAGE_MAX_ITEMS } from "@/lib/ai/jevInboxTriage";
import { jevInboxTriage } from "@/lib/ai/jevInboxTriageRun";
import type { UserId } from "@/lib/ids";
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
    await request.json().catch((error: unknown) => {
      console.warn("[inbox-zero preview] Could not parse the request body", error instanceof Error ? error.name : "unknown");
      return null;
    })
  );
  if (!parsed.success) {
    return NextResponse.json({ message: "Invalid Inbox Zero rules" }, { status: 400 });
  }

  const rules = parseInboxZeroRules(parsed.data);
  if (!rules) {
    return NextResponse.json({ message: "Invalid Inbox Zero rules" }, { status: 400 });
  }
  if (rules.safeUpdates) {
    return NextResponse.json({ message: "Archive safe is unavailable" }, { status: 404 });
  }

  const jevOn = await isFeatureEnabled(HTPR_9045_JEV_INBOX_TRIAGE_FLAG, session.userId);
  const notifications = await loadActiveInboxZeroNotifications(session.userId, undefined, undefined, Boolean(rules.safeUpdates) || jevOn);
  const doneTitlesPromise = loadInboxZeroDoneTitlesByProject(notifications);
  let evaluationRules = jevOn ? rules : withoutJevTriage(rules);
  if (jevOn) {
    const loadJevNotificationIds = async () => {
      const candidates = jevTriageCandidates(notifications, session.userId, rules.keep);
      const { noiseIds } = await jevInboxTriage({ items: candidates.map((candidate) => candidate.item), userId: session.userId as UserId });
      const noise = new Set(noiseIds);
      const jevNotificationIds: number[] = [];
      for (const candidate of candidates) if (noise.has(candidate.key) && jevNotificationIds.length + candidate.notificationIds.length <= JEV_TRIAGE_MAX_ITEMS) jevNotificationIds.push(...candidate.notificationIds);
      return jevNotificationIds;
    };
    const [triage] = await Promise.allSettled([loadJevNotificationIds(), doneTitlesPromise]);
    if (triage.status === "rejected") throw triage.reason;
    evaluationRules = { ...rules, jevNotificationIds: triage.value };
  }
  const doneTitlesByProject = await doneTitlesPromise;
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

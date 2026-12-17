import { NextRequest, NextResponse } from "next/server";
import { LogType, Status } from "@prisma/client";
import { getServerCookieUser } from "@/lib/auth/serverUser";
import { isFeatureEnabled } from "@/lib/flags";
import { HTPR_9284_AI_CHAT_CHANGE_LOG_FLAG } from "@/lib/flags/definitions/htpr-9284-ai-chat-change-log";
import prisma from "@/lib/prisma";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const NO_STORE = { "Cache-Control": "no-store" };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseAudit(log: string): Record<string, unknown> | null {
  try {
    const parsed: unknown = JSON.parse(log);
    return isRecord(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

function auditValue(value: unknown): string | boolean {
  if (typeof value === "string" || typeof value === "boolean") return value;
  return value == null ? "" : String(value);
}

export async function GET(request: NextRequest) {
  const user = await getServerCookieUser();
  if (!user) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401, headers: NO_STORE });
  }
  const teamId = request.nextUrl.searchParams.get("teamId")?.trim() ?? "";
  if (!teamId) {
    if (!(await isFeatureEnabled(HTPR_9284_AI_CHAT_CHANGE_LOG_FLAG, user.id))) {
      return NextResponse.json({ error: "Not available" }, { status: 404, headers: NO_STORE });
    }
    return NextResponse.json({ error: "teamId is required" }, { status: 400, headers: NO_STORE });
  }
  const [enabled, team] = await Promise.all([
    isFeatureEnabled(HTPR_9284_AI_CHAT_CHANGE_LOG_FLAG, user.id),
    prisma.team.findUnique({
      relationLoadStrategy: "join",
      where: { id: teamId },
      select: { id: true, googleAccount: { select: { userId: true } } },
    }),
  ]);
  if (!enabled) {
    return NextResponse.json({ error: "Not available" }, { status: 404, headers: NO_STORE });
  }
  if (!team) {
    return NextResponse.json({ error: "Team not found" }, { status: 404, headers: NO_STORE });
  }
  if (team.googleAccount.userId !== user.id) {
    return NextResponse.json({ error: "Only the team owner can read this log" }, { status: 403, headers: NO_STORE });
  }
  const rows = await prisma.logs.findMany({
    where: {
      type: LogType.Team,
      status: Status.Normal,
      AND: [
        { log: { contains: '"event":"ai_team_setting"' } },
        { log: { contains: `"teamId":${JSON.stringify(teamId)}` } },
      ],
    },
    orderBy: { createdAt: "desc" },
    take: 100,
    select: { id: true, log: true, createdAt: true },
  });
  const entries = rows.flatMap((row) => {
    const parsed = parseAudit(row.log);
    if (!parsed || parsed.event !== "ai_team_setting" || parsed.teamId !== teamId) return [];
    const who = typeof parsed.who === "number" && Number.isFinite(parsed.who) ? parsed.who : null;
    return [{
      id: row.id,
      when: row.createdAt.toISOString(),
      who,
      action: typeof parsed.action === "string" ? parsed.action : "",
      what: typeof parsed.what === "string" ? parsed.what : "",
      from: auditValue(parsed.from),
      to: auditValue(parsed.to),
    }];
  });
  const whoIds = [...new Set(entries.flatMap((entry) => entry.who === null ? [] : [entry.who]))];
  const people = whoIds.length
    ? await prisma.user.findMany({ where: { id: { in: whoIds } }, select: { id: true, displayName: true, email: true } })
    : [];
  const names = new Map<number, string>(people.map((person): [number, string] => [person.id, person.displayName?.trim() || person.email || `Person ${person.id}`]));
  return NextResponse.json({
    entries: entries.map((entry) => ({
      ...entry,
      whoName: entry.who === null ? "Unknown person" : names.get(entry.who) ?? `Person ${entry.who}`,
    })),
  }, { headers: NO_STORE });
}

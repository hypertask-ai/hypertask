import type { TeamId, UserId } from "@/lib/ids";

export function slackConnectHref(teamId: TeamId | null | undefined): string {
  const id = teamId?.trim();
  return id
    ? `/api/slack/install?teamId=${encodeURIComponent(id)}`
    : "/api/slack/install";
}

export async function resolveSlackInstallTeamId(
  userId: UserId,
  requestedTeamId: string | null | undefined,
  hasAccess: (userId: UserId, teamId: TeamId) => Promise<boolean>,
  soleTeamId: (userId: UserId) => Promise<string | null>,
): Promise<string | null> {
  const requested = requestedTeamId?.trim() ?? "";
  if (requested) {
    return (await hasAccess(userId, requested as TeamId)) ? requested : null;
  }
  return soleTeamId(userId);
}

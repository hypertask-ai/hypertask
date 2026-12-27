import type { TeamId, UserId } from "@/lib/ids";

export function slackConnectHref(teamId: TeamId | string | null | undefined): string {
  const id = teamId?.trim();
  return id
    ? `/api/slack/install?teamId=${encodeURIComponent(id)}`
    : "/api/slack/install";
}

export async function resolveSlackInstallTeamId(
  userId: UserId | number,
  requestedTeamId: string | null | undefined,
  hasAccess: (userId: UserId | number, teamId: TeamId | string) => Promise<boolean>,
  soleTeamId: (userId: UserId | number) => Promise<string | null>,
): Promise<string | null> {
  const requested = requestedTeamId?.trim() ?? "";
  if (requested) {
    return (await hasAccess(userId, requested)) ? requested : null;
  }
  return soleTeamId(userId);
}

import type { TeamId } from "@/lib/ids";


const LAST_BOARD_TEAM_KEY = "lastBoardTeamId";

export function getLastBoardTeam(): string | null {
  try {
    return window.localStorage.getItem(LAST_BOARD_TEAM_KEY);
  } catch {
    return null;
  }
}

export function setLastBoardTeam(teamId: TeamId | string): void {
  try {
    window.localStorage.setItem(LAST_BOARD_TEAM_KEY, teamId);
  } catch (error) {
    console.warn("[lastBoardTeam] Could not save the last board team", error instanceof Error ? error.message : "unknown");
  }
}

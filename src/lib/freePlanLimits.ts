export const FREE_PLAN_MAX_BOARDS = 2;
export const FREE_PLAN_MAX_TICKETS = 250;
export const FREE_PLAN_MAX_FILE_MEGABYTES = 25;
export const FREE_PLAN_MAX_FILE_BYTES = FREE_PLAN_MAX_FILE_MEGABYTES * 1024 * 1024;
export const FREE_BOARD_LIMIT = 3;

export type FreePlanLimitFlags = {
  planLimits: boolean;
  unlimitedBoards?: boolean;
};

export type FreePlanLimitLine = {
  title: string;
  amount: string;
};

export function freePlanLimitLines(flags: FreePlanLimitFlags): FreePlanLimitLine[] {
  const boardAmount = flags.planLimits && flags.unlimitedBoards
    ? "Unlimited boards"
    : `Up to ${flags.planLimits ? FREE_PLAN_MAX_BOARDS : FREE_BOARD_LIMIT} boards (archived don't count)`;
  const lines: FreePlanLimitLine[] = [
    {
      title: "Boards",
      amount: boardAmount,
    },
    {
      title: "Open tickets",
      amount: "Unlimited tickets",
    },
  ];
  if (!flags.planLimits) return lines;
  lines.push({
    title: "Files",
    amount: `Up to ${FREE_PLAN_MAX_FILE_MEGABYTES} MB each on tickets and comments`,
  });
  lines.push({
    title: "Teams already over a limit",
    amount: "Keep everything; you just can't add more until you're under it or upgrade",
  });
  lines.push({
    title: "Storage",
    amount: "Up to 2 GB attachment storage per team",
  });
  return lines;
}

export function freePlanLimitCopy(flags: FreePlanLimitFlags): string[] {
  return freePlanLimitLines(flags).map((line) => line.amount);
}

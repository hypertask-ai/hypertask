import { Metadata } from "next";
import { requireServerCookieUser } from "@/lib/auth/serverUser";
import { slimUserForCookie } from "@/lib/auth/slimUserCookie";
import { isFeatureEnabled } from "@/lib/flags";
import { HTPR_9828_TIME_LAYOUT_STABILITY_FLAG } from "@/lib/flags/definitions/htpr-9828-time-layout-stability";
import { parseTimeReportFilters } from "@/lib/timeReportFilters";
import { administeredProjectIds } from "@/lib/timeTracking";
import type { IUser } from "@/models/model";
import TimeComp from "./TimeComp";

export const metadata: Metadata = {
  title: "Time",
};

export default async function TimePage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const user = await requireServerCookieUser();
  if (!(await isFeatureEnabled(HTPR_9828_TIME_LAYOUT_STABILITY_FLAG, user.id))) {
    return <TimeComp initialUser={null} initialCanViewOthers={false} />;
  }
  const params = new URLSearchParams();
  Object.entries(await searchParams).forEach(([key, value]) =>
    [value ?? []].flat().forEach((item) => params.append(key, item))
  );
  const parsed = parseTimeReportFilters(params, user.id);
  const initialCanViewOthers =
    parsed.success &&
    (
      await administeredProjectIds(user.id, {
        teamId: parsed.filters.teamId,
        boardIds: parsed.filters.boardIds,
      })
    ).length > 0;
  return (
    <TimeComp
      initialUser={slimUserForCookie(user) as unknown as IUser}
      initialCanViewOthers={initialCanViewOthers}
    />
  );
}

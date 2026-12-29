import { Metadata } from "next";
import { requireServerCookieUser } from "@/lib/auth/serverUser";
import { slimUserForCookie } from "@/lib/auth/slimUserCookie";
import { parseTimeReportFilters } from "@/lib/timeReportFilters";
import { administeredProjectIds } from "@/lib/timeTracking";
import type { UserId } from "@/lib/ids";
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
  const params = new URLSearchParams();
  Object.entries(await searchParams).forEach(([key, value]) =>
    [value ?? []].flat().forEach((item) => params.append(key, item))
  );
  const parsed = parseTimeReportFilters(params, user.id as UserId);
  const initialCanViewOthers =
    parsed.success &&
    (
      await administeredProjectIds(user.id as UserId, {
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

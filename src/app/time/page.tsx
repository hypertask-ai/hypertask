import { Metadata } from "next";
import { requireServerCookieUser } from "@/lib/auth/serverUser";
import { slimUserForCookie } from "@/lib/auth/slimUserCookie";
import { isFeatureEnabled } from "@/lib/flags";
import { HTPR_9828_TIME_LAYOUT_STABILITY_FLAG } from "@/lib/flags/definitions/htpr-9828-time-layout-stability";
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
  const { team } = await searchParams;
  const adminProjectIds = await administeredProjectIds(user.id, {
    teamId: typeof team === "string" && team ? team : undefined,
  });
  return (
    <TimeComp
      initialUser={slimUserForCookie(user) as unknown as IUser}
      initialCanViewOthers={adminProjectIds.length > 0}
    />
  );
}

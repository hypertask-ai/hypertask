import { Metadata } from "next";
import { requireServerCookieUser } from "@/lib/auth/serverUser";
import { slimUserForCookie } from "@/lib/auth/slimUserCookie";
import { isFeatureEnabled } from "@/lib/flags";
import { HTPR_9828_TIME_LAYOUT_STABILITY_FLAG } from "@/lib/flags/definitions/htpr-9828-time-layout-stability";
import type { IUser } from "@/models/model";
import TimeComp from "./TimeComp";

export const metadata: Metadata = {
  title: "Time",
};

export default async function TimePage() {
  const user = await requireServerCookieUser();
  const initialUser = (await isFeatureEnabled(HTPR_9828_TIME_LAYOUT_STABILITY_FLAG, user.id))
    ? (slimUserForCookie(user) as unknown as IUser)
    : null;
  return <TimeComp initialUser={initialUser} />;
}

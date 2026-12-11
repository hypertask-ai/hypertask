import { notFound } from "next/navigation";

import { requireServerCookieUser } from "@/lib/auth/serverUser";
// eslint-disable-next-line @typescript-eslint/no-restricted-imports -- Server route gates the Pages screen.
import { isFeatureEnabled } from "@/lib/flags";
import { HTPR_7298_STANDALONE_PAGES_FLAG } from "@/lib/flags/definitions/htpr-7298-standalone-pages";
import PagesListScreen from "./PagesListScreen";

export const metadata = { title: "Pages" };

export default async function Pages() {
  const user = await requireServerCookieUser();
  if (!(await isFeatureEnabled(HTPR_7298_STANDALONE_PAGES_FLAG, user.id))) notFound();
  return <PagesListScreen currentUser={user} />;
}

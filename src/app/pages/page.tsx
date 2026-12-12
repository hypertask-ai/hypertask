import { notFound } from "next/navigation";

import { requireServerCookieUser } from "@/lib/auth/serverUser";
import PagesListScreen from "./PagesListScreen";

export const metadata = { title: "Pages" };

export default async function Pages() {
  const user = await requireServerCookieUser();
  return <PagesListScreen currentUser={user} />;
}

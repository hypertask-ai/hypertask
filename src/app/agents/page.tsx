import type { Metadata } from "next";
import { requireServerCookieUser } from "@/lib/auth/serverUser";
import AgentsRegister from "./AgentsRegister";

export const metadata: Metadata = {
  title: "Agents",
};

export default async function AgentsPage() {
  const currentUser = await requireServerCookieUser("/login");

  return <AgentsRegister currentUser={currentUser} />;
}

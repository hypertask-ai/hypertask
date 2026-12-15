import type { Metadata } from "next";
import { requireServerCookieUser } from "@/lib/auth/serverUser";
import AgentDetail from "./AgentDetail";

export const metadata: Metadata = {
  title: "Agent",
};

export default async function AgentPage(props: {
  params: Promise<{ agentId: string }>;
}) {
  const { agentId } = await props.params;
  const currentUser = await requireServerCookieUser("/login");

  return <AgentDetail agentId={agentId} currentUser={currentUser} />;
}

import { Metadata } from "next";
import { requireServerCookieUser } from "@/lib/auth/serverUser";
import ChatClient from "./ChatClient";

export const metadata: Metadata = {
  title: "AI Chat",
};

export default async function ChatPage() {
  await requireServerCookieUser("/login");

  return <ChatClient />;
}

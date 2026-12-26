import taskDetailConfig from "@/lib/configs/taskDetail.config";
import type { TicketStart } from "./holdTicketStart";

export function initialTicketPosition({
  hasDeepLink,
  scrollSetting,
  fromInbox,
  lastReadAt,
  firstUnreadCommentId,
}: {
  hasDeepLink: boolean;
  scrollSetting: string;
  fromInbox: boolean;
  lastReadAt: string | Date | null | undefined;
  firstUnreadCommentId?: number;
}): "deepLink" | "top" | "firstUnread" | "bottom" {
  if (hasDeepLink) return "deepLink";
  if (fromInbox ? scrollSetting === "None" : scrollSetting !== "Bottom") return "top";
  if (lastReadAt == null) return "top";
  if (firstUnreadCommentId != null) return "firstUnread";
  return "bottom";
}

export function ticketStartFrom({ searchParams, ...known }: {
  searchParams: { get: (name: string) => string | null } | null;
  scrollSetting: string;
  lastReadAt: string | Date | null | undefined;
  firstUnreadCommentId?: number;
}): TicketStart {
  const { commentId, reply, audio, inboxFlow } = taskDetailConfig.searchParams;
  const position = initialTicketPosition({
    ...known,
    hasDeepLink: [commentId, reply, audio].some((param) => searchParams?.get(param)),
    fromInbox: !!searchParams?.get(inboxFlow),
  });
  return position === "bottom" || position === "firstUnread" ? position : "top";
}

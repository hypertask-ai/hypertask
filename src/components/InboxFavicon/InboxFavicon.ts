import { useEffect } from "react";
import { usePathname } from "next/navigation";
import { useGetNotificationCount } from "@/hooks/Inbox/useGetNotifications";
import { restoreDefaultFavicon, syncInboxFavicon } from "@/lib/favicon/dynamicInboxFavicon";

type InboxFaviconProps = { accountId: number; enabled: boolean };

export default function InboxFavicon({ accountId, enabled }: InboxFaviconProps): null {
  const pathname = usePathname();
  const { data: count } = useGetNotificationCount(accountId, { enabled: enabled && accountId > 0 });
  useEffect(() => syncInboxFavicon(document, count.all), [count.all, pathname]);
  useEffect(() => () => restoreDefaultFavicon(document), []);
  return null;
}

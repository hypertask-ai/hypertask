import { useEffect } from "react";
import { usePathname } from "next/navigation";
import { useFlag } from "@/hooks/useFlag";
import { useGetNotificationCount } from "@/hooks/Inbox/useGetNotifications";
import { HTPR_9693_DYNAMIC_INBOX_FAVICON_FLAG } from "@/lib/flags/definitions/htpr-9693-dynamic-inbox-favicon";
import { restoreDefaultFavicon, syncInboxFavicon } from "@/lib/favicon/dynamicInboxFavicon";

export const useInboxFavicon = (accountId: number, enabled: boolean): void => {
  const inboxFavicon = useFlag(HTPR_9693_DYNAMIC_INBOX_FAVICON_FLAG);
  const pathname = usePathname();
  const { data: count } = useGetNotificationCount(accountId, {
    enabled: inboxFavicon && enabled && accountId > 0,
  });
  useEffect(
    inboxFavicon
      ? () => syncInboxFavicon(document, count.all)
      : () => restoreDefaultFavicon(document),
    [inboxFavicon, count.all, pathname],
  );
  useEffect(() => () => restoreDefaultFavicon(document), []);
};

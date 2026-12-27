import { usePathname } from "next/navigation";
import { useFlag } from "@/hooks/useFlag";
import { HTPR_10911_PHONE_TICKET_PAGE_FLAG } from "@/lib/flags/definitions/htpr-10911-phone-ticket-page";
import { useShownPath } from "@/hooks/Task Detail/useShownPath";

export function useTicketBarShown() {
  const shownPath = useShownPath(usePathname());
  return useFlag(HTPR_10911_PHONE_TICKET_PAGE_FLAG) && !!shownPath?.startsWith("/detail");
}

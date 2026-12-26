import { ticketStartScript } from "@/lib/taskDetail/holdTicketStart";

export function TicketStartScript() {
  return <script id="ht-ticket-start" dangerouslySetInnerHTML={{ __html: ticketStartScript() }} />;
}

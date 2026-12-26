import { ticketStartScript } from "@/lib/taskDetail/holdTicketStart";

const TICKET_READ_ID = "ht-ticket-read";

export function TicketStartScript() {
  return (
    <>
      <link rel="expect" href={`#${TICKET_READ_ID}`} blocking="render" />
      <script id="ht-ticket-start" dangerouslySetInnerHTML={{ __html: ticketStartScript() }} />
    </>
  );
}

export function TicketReadMarker() {
  return <template id={TICKET_READ_ID} />;
}

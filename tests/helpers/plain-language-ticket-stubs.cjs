const stub = {
  PlainLanguageTicketError: class PlainLanguageTicketError extends Error {},
  hasPlainLanguageTicketBlock: () => true,
  assertPlainLanguageTicketBlock: () => {},
  isInternalAgentTicketBoard: () => false,
  plainLanguageTicketRefusalMessage: () => "",
};
module.exports = {
  "@/lib/tickets/plainLanguageTicket.mjs": stub,
  "@/lib/tickets/plainLanguageTicket": stub,
  "@/lib/tickets/plainLanguageTicketEnforcement": stub,
};

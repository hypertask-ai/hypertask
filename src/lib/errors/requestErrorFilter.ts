import type { Instrumentation } from "next";

type RequestErrorContext = Parameters<Instrumentation.onRequestError>[2];

const CLIENT_ABORTED_RSC_MESSAGE = "The destination stream closed early.";

const MALFORMED_ROUTER_STATE_HEADER_MESSAGES = new Set([
  "The router state header was sent but could not be parsed.",
  "The router state header was too large.",
  "Multiple router state headers were sent. This is not allowed.",
]);

export function isExpectedClientAbortedRscPayload(
  error: unknown,
  context: RequestErrorContext | null | undefined,
) {
  if (!context) return false;

  return (
    error instanceof Error &&
    error.message === CLIENT_ABORTED_RSC_MESSAGE &&
    context.routerKind === "App Router" &&
    context.routeType === "render" &&
    context.renderSource === "react-server-components-payload"
  );
}

export function isMalformedRouterStateHeader(
  error: unknown,
  context: RequestErrorContext | null | undefined,
) {
  if (!context) return false;

  return (
    error instanceof Error &&
    MALFORMED_ROUTER_STATE_HEADER_MESSAGES.has(error.message) &&
    context.routerKind === "App Router"
  );
}

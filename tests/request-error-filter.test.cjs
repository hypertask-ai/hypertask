const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");

const root = path.resolve(__dirname, "..");
const jiti = require("jiti")(
  path.join(root, "tests/request-error-filter.test.cjs"),
  {
    interopDefault: true,
    alias: { "@": path.join(root, "src") },
  },
);
const {
  isExpectedClientAbortedRscPayload,
  isMalformedRouterStateHeader,
} = jiti(
  path.join(root, "src/lib/errors/requestErrorFilter.ts"),
);

const rscPayloadContext = {
  routerKind: "App Router",
  routeType: "render",
  renderSource: "react-server-components-payload",
};

test("ignores the Next.js client-aborted RSC payload error", () => {
  assert.equal(
    isExpectedClientAbortedRscPayload(
      new Error("The destination stream closed early."),
      rscPayloadContext,
    ),
    true,
  );
});

test("keeps reporting real errors with similar messages or contexts", () => {
  assert.equal(
    isExpectedClientAbortedRscPayload(
      new Error("The destination stream closed early while saving."),
      rscPayloadContext,
    ),
    false,
  );
  assert.equal(
    isExpectedClientAbortedRscPayload(
      new Error("The destination stream closed early."),
      {
        ...rscPayloadContext,
        routeType: "action",
      },
    ),
    false,
  );
  assert.equal(
    isExpectedClientAbortedRscPayload(
      new Error("The destination stream closed early."),
      {
        ...rscPayloadContext,
        renderSource: "server-rendering",
      },
    ),
    false,
  );
  assert.equal(
    isExpectedClientAbortedRscPayload(
      "The destination stream closed early.",
      rscPayloadContext,
    ),
    false,
  );
  assert.equal(
    isExpectedClientAbortedRscPayload(
      new Error("The destination stream closed early."),
      {
        ...rscPayloadContext,
        routerKind: "Pages Router",
      },
    ),
    false,
  );
  assert.equal(
    isExpectedClientAbortedRscPayload(
      new Error("The destination stream closed early."),
      undefined,
    ),
    false,
  );
});

const outerRenderCatchContext = {
  routerKind: "App Router",
  routePath: "/(tutorial space)/demo/page",
  routeType: "render",
  revalidateReason: undefined,
};

test("ignores malformed Next.js router state headers sent by clients", () => {
  for (const message of [
    "The router state header was sent but could not be parsed.",
    "The router state header was too large.",
    "Multiple router state headers were sent. This is not allowed.",
  ]) {
    assert.equal(
      isMalformedRouterStateHeader(new Error(message), outerRenderCatchContext),
      true,
      message,
    );
  }
});

test("keeps reporting errors that only resemble a malformed router state header", () => {
  assert.equal(
    isMalformedRouterStateHeader(
      new Error("The router state header was sent but could not be parsed. Retry failed."),
      outerRenderCatchContext,
    ),
    false,
  );
  assert.equal(
    isMalformedRouterStateHeader(
      "The router state header was sent but could not be parsed.",
      outerRenderCatchContext,
    ),
    false,
  );
  assert.equal(
    isMalformedRouterStateHeader(
      new Error("The router state header was sent but could not be parsed."),
      { ...outerRenderCatchContext, routerKind: "Pages Router" },
    ),
    false,
  );
  assert.equal(
    isMalformedRouterStateHeader(
      new Error("The router state header was sent but could not be parsed."),
      undefined,
    ),
    false,
  );
});

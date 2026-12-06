const test = require("node:test");
const assert = require("node:assert/strict");
const { loadModule } = require("./helpers/loadModule.cjs");
const h = loadModule("src/utils/controllers/stripe/checkoutSessionHelpers.ts", { "@/lib/redis": {} });

test("checkout validation rejects invalid terms and unsafe return URLs", () => {
  for (const value of [undefined, "", "undefined", "null"]) assert.equal(h.validConfiguredPriceId(value), false);
  assert.equal(h.validConfiguredPriceId("price_pro"), true);
  assert.equal(h.nonEmptyString(" team "), "team");
  for (const value of [null, 42, "  "]) assert.equal(h.nonEmptyString(value), null);
  for (const mode of ["Trial", "Normal"]) assert.equal(h.checkoutMode(mode), mode);
  assert.equal(h.checkoutMode("trial"), null);
  assert.equal(h.isAllowedCheckoutReturnUrl("https://app.hypertask.ai/project?id=7", "https://app.hypertask.ai"), true);
  for (const url of ["/project", "https://evil.test", "javascript:alert(1)"]) {
    assert.equal(h.isAllowedCheckoutReturnUrl(url, "https://app.hypertask.ai"), false);
  }
});

test("configured origin uses the primary URL, then the fallback, and rejects invalid configuration", () => {
  for (const [env, expected] of [[{}, null], [{ NEXT_PUBLIC_BASEURL: "invalid" }, null], [{ NEXT_PUBLIC_APP_URL: "https://fallback.test/path" }, "https://fallback.test"], [{ NEXT_PUBLIC_BASEURL: "https://primary.test/path", NEXT_PUBLIC_APP_URL: "https://fallback.test" }, "https://primary.test"]]) {
    const configured = loadModule("src/utils/controllers/stripe/checkoutSessionHelpers.ts", { "@/lib/redis": {} }, { globals: { process: { env } } });
    assert.equal(configured.configuredAppOrigin(), expected);
  }
});

test("checkout matching preserves trial defaults, billing identity and return destinations", () => {
  const desired = { customerId: "cus_1", teamId: "team", googleAccountId: "account", priceId: "price", checkoutMode: "Trial", quantity: 2, returnUrl: "https://app.test/ok", cancelUrl: "https://app.test/cancel" };
  const session = { customer: { id: "cus_1" }, url: "https://checkout.stripe.com/session", success_url: desired.returnUrl, cancel_url: desired.cancelUrl, metadata: { teamId: "team", googleAccountId: "account", priceId: "price", checkoutMode: "Trial", checkoutQuantity: "2" } };
  assert.equal(h.sessionMatchesDesired(session, desired), true);
  assert.equal(h.sessionBillingMatchesDesired({ ...session, customer: "cus_1" }, desired), true);
  for (const key of ["customerId", "teamId", "googleAccountId", "priceId", "checkoutMode", "quantity", "trialDays"]) {
    assert.equal(h.sessionBillingMatchesDesired(session, { ...desired, [key]: "different" }), false);
  }
  for (const patch of [{ url: null }, { success_url: "other" }, { cancel_url: "other" }, { metadata: { ...session.metadata, checkoutIntent: "start-plan" } }]) {
    assert.equal(h.sessionMatchesDesired({ ...session, ...patch }, desired), false);
  }
  assert.equal(h.checkoutSubscriptionId({ subscription: "sub_1" }), "sub_1");
  assert.equal(h.checkoutSubscriptionId({ subscription: { id: "sub_1" } }), "sub_1");
  assert.equal(h.checkoutSubscriptionId({ subscription: null }), undefined);
  for (const subscription of [{ status: "trialing" }, { trial_start: 0 }, { trial_end: 123 }]) assert.equal(h.hasHistoricalTrial([subscription]), true);
  assert.equal(h.hasHistoricalTrial([{ status: "active", trial_start: null, trial_end: null }]), false);
  for (const error of [{ statusCode: 400 }, { type: "StripeCardError" }]) assert.equal(h.isDefinitiveStripeFailure(error), true);
  for (const error of [null, { statusCode: 409 }, { statusCode: 429 }, { statusCode: 500 }]) assert.equal(h.isDefinitiveStripeFailure(error), false);
});

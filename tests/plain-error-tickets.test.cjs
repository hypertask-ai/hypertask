const assert = require("node:assert/strict");
const test = require("node:test");

const helperUrl = new URL("../src/lib/errors/plainIncident.mjs", `file://${__filename}`);

const PRISMA = "Invalid `prisma.team.findUnique()` invocation: where id undefined";

test("maps paths to product page names", async () => {
  const { plainPageName } = await import(helperUrl);
  assert.equal(plainPageName("/onboarding"), "onboarding");
  assert.equal(plainPageName("https://app.hypertask.ai/detail/project-15/7094?x=1"), "a ticket page");
  assert.equal(plainPageName("/api/mcp/tasks/create"), "the agent and CLI API");
  assert.equal(plainPageName("/settings/billing"), "the settings page");
  assert.equal(plainPageName("/inbox"), "the inbox");
  assert.equal(plainPageName("/something-new"), "the app");
  assert.equal(plainPageName(undefined), "the app");
});

test("maps raw messages to plain words", async () => {
  const { plainProblem } = await import(helperUrl);
  assert.equal(plainProblem(PRISMA), "looking up a team failed");
  assert.equal(plainProblem("Invalid `prisma.task.create()` invocation"), "saving a task failed");
  assert.equal(plainProblem("request timed out"), "a request took too long");
  assert.equal(plainProblem("TypeError: fetch failed"), "the server could not reach another service");
  assert.equal(plainProblem("Unauthorized"), "a request was refused as not signed in");
  assert.equal(plainProblem("boom"), "an unexpected error");
});

test("common production failures get their own plain problem instead of an unexpected error", async () => {
  const { plainProblem } = await import(helperUrl);
  const cases = [
    ["Timed out fetching a new connection from the connection pool. (connection limit: 5)", "the database had no free connections"],
    ["PrismaClientInitializationError: Can't reach database server at db:5432", "the server could not reach the database"],
    ["PrismaClientKnownRequestError: Unique constraint failed on the fields: (`email`)", "a save clashed with a record that already exists"],
    ["Foreign key constraint violated: `Task_projectId_fkey (index)`", "a save pointed to a record that no longer exists"],
    ["P2025 Record to update not found.", "a record it needed was not found"],
    ["PrismaClientUnknownRequestError: something odd", "a database request failed"],
    ["SyntaxError: Unexpected token '<', \"<!DOCTYPE \"... is not valid JSON", "some data arrived in a broken format"],
    ["Unexpected end of JSON input", "some data arrived in a broken format"],
    ["PayloadTooLargeError: request entity too large", "a request was too large"],
    ["Error: Missing environment variable STRIPE_SECRET_KEY", "a server setting is missing"],
    ["HTTP 429 Too Many Requests", "a service refused because of too many requests"],
    ["Request failed with status code 502", "another service was down or overloaded"],
    ["Service Unavailable", "another service was down or overloaded"],
    ["ReplyError: WRONGTYPE Operation against a key holding the wrong kind of value", "the cache service failed"],
    ["StripeInvalidRequestError: No such customer: 'cus_123'", "a Stripe billing step failed"],
    ["AI_APICallError: Overloaded", "an AI model request failed"],
    ["ChunkLoadError: Loading chunk 9283 failed.", "part of the page failed to download"],
    ["Error: Hydration failed because the server rendered HTML didn't match the client.", "the page did not match what the server sent"],
    ["Minified React error #185; visit https://react.dev/errors/185", "part of the page crashed while drawing"],
    ["TypeError: Cannot read properties of undefined (reading 'id')", "the code read data that was missing"],
    ["TypeError: e.map is not a function", "the code called something that does not exist"],
  ];
  for (const [message, expected] of cases) assert.equal(plainProblem(message), expected, message);
});

test("unmatched messages become a short redacted phrase, and unusable ones fall back", async () => {
  const { plainProblem, plainTitle } = await import(helperUrl);
  const leaky =
    "Error: Something went wrong saving the board order for user jane@example.com at " +
    "https://app.hypertask.ai/x?token=abc123 key=secret Bearer abc.def id 3f2a9c1b-1111-2222-3333-444455556666";
  const phrase = plainProblem(leaky);
  assert.equal(phrase, "something went wrong saving the board order");
  assert.doesNotMatch(phrase, /jane|example|token|secret|abc|3f2a|https/);
  assert.equal(
    plainProblem("Error: Board column order could not be saved because the section list changed\n    at save (board.js:1:1)"),
    "board column order could not be saved",
  );
  assert.equal(plainProblem("[board-webhook] delivery failed for webhook 123"), "delivery failed for webhook");
  for (const unusable of ["", "x", "Network Error", "Error: unknown error", "a".repeat(500), undefined]) {
    assert.equal(plainProblem(unusable), "an unexpected error", String(unusable));
  }
  const longest = plainTitle({
    kind: "spike",
    url: "/agents",
    message: "Uncaught Error: Could not find the selected label in the list of labels used by this workspace today",
  });
  assert.equal(longest, "Server error spike on the agents and chat area: could not find the selected label in the list");
  assert.ok(longest.length < 99);
});

test("titles are short, plain and never start with a bracket prefix or bare Error", async () => {
  const { plainTitle, plainSummary } = await import(helperUrl);
  const title = plainTitle({ url: "/onboarding", message: PRISMA });
  assert.equal(title, "Server error on onboarding: looking up a team failed");
  assert.ok(title.length < 100);
  assert.doesNotMatch(title, /^\[|^Error$/);
  assert.equal(plainTitle({ kind: "spike", message: "x" }), "Server error spike: an unexpected error");
  assert.ok(plainTitle({ url: "/x", message: "a".repeat(500) }).length <= 99);
  assert.match(
    plainSummary({ url: "/onboarding", message: PRISMA }),
    /^Something failed on the server \(looking up a team failed\). Someone was using onboarding/,
  );
  const dash = String.fromCharCode(8212);
  assert.ok(!title.includes(dash) && !plainSummary({ message: PRISMA }).includes(dash));
});

test("browser errors say browser, not server", async () => {
  const { plainTitle, plainSummary } = await import(helperUrl);
  assert.equal(
    plainTitle({ url: "/inbox", source: "client", message: "boom" }),
    "Browser error on the inbox: an unexpected error",
  );
  assert.match(plainSummary({ source: "client", message: "boom" }), /^Something failed in the browser/);
  assert.match(plainSummary({ source: "server", message: "boom" }), /^Something failed on the server/);
});

test("ticket template block must open the description", async () => {
  const mod = await import("../src/lib/tickets/plainLanguageTicket.mjs");
  const html = mod.renderPlainLanguageTicketDescription({ whatWrongOrWanted: "Checkout failed.", whoItAffects: "testers", recommendedCourseAndWhy: "Fix checkout.", whatValentinMustDecide: "nothing", howToUndo: "revert" });
  assert.equal(mod.hasPlainLanguageTicketBlock(html), true);
  assert.equal(mod.hasPlainLanguageTicketBlock(`<p>intro</p>${html}`), false);
});

import assert from "node:assert/strict";
import test from "node:test";

import {
  DIGEST_VERSION,
  MAX_CATCHUP_TOPIC_ENTRIES,
  MAX_TOPIC_ENTRIES,
  buildDigestEntries,
  entrySummary,
  entryTitle,
  plainText,
  type ShippedTicket,
} from "../src/lib/rocketDigest/entries";
import {
  RELEASE_SECTION_TITLES,
  isEndUserFeature,
  isInternalLabel,
  toShippedTickets,
  type ReleaseEventRow,
} from "../src/lib/rocketDigest/selection";
import { digestUntil, isOutdatedDigest } from "../src/lib/rocketDigest/cursor";

const day = (iso: string) => new Date(`${iso}T07:23:00.000Z`);

function ticket(overrides: Partial<ShippedTicket> = {}): ShippedTicket {
  return {
    uniqueIndex: 9001,
    title: "Sticky note colours",
    description:
      "<p><strong>What&#x27;s wrong or wanted:</strong> Note colours reset after a reload. <strong>Who it affects:</strong> everyone.</p>",
    releasedAt: day("2026-11-02"),
    kind: "feature",
    ...overrides,
  };
}

type TaskRow = Partial<ReleaseEventRow["task"]>;

function row({
  timestamp,
  from,
  task,
}: { timestamp?: Date; from?: string; task?: TaskRow } = {}): ReleaseEventRow {
  return {
    from,
    timestamp: timestamp ?? day("2026-11-02"),
    task: {
      uniqueIndex: 9001,
      title: "Sticky note colours",
      description: "<p>Shipped.</p>",
      section: "Flag: Everyone",
      deletedAt: null,
      taskLabels: [{ label: { value: "FEATURE 💎" } }],
      ...task,
    },
  };
}

test("plainText drops markup and decodes the handful of entities we post", () => {
  assert.equal(
    plainText("<p>Note colours <strong>reset</strong> &amp; revert&nbsp;now</p><ul><li>One</li></ul>"),
    "Note colours reset & revert now One",
  );
});

test("entryTitle drops ticket and type prefixes", () => {
  assert.equal(entryTitle("HTPR-8948 [BUGFIX] Panel went quiet"), "Panel went quiet");
  assert.equal(entryTitle("[FEATURE] Board picker"), "Board picker");
});

test("entrySummary keeps the first field and stops before the next one", () => {
  assert.equal(
    entrySummary(
      "<p><strong>What&#x27;s wrong or wanted:</strong> Panel stopped updating 3 weeks ago.</p><p><strong>Who it affects:</strong> every user.</p>",
    ),
    "Panel stopped updating 3 weeks ago.",
  );
  assert.equal(
    entrySummary("<p>Boards open faster now. Vitals read from cache.</p>"),
    "Boards open faster now.",
  );
});

test("buildDigestEntries keeps the newest topics when it caps a run", () => {
  const tickets = Array.from({ length: 13 }, (_, index) =>
    ticket({
      uniqueIndex: index + 1,
      title: `Change ${index + 1}`,
      description: `<p>Change ${index + 1} makes the board easier to read.</p>`,
      releasedAt: new Date(day("2026-10-01").getTime() + index * 3_600_000),
    }),
  );

  const first = buildDigestEntries(tickets, { maxTopics: 10 });
  assert.equal(first.length, 10);
  assert.equal(first[0].title, "Change 4");
  assert.equal(first.at(-1)?.title, "Change 13");
  assert.equal(MAX_TOPIC_ENTRIES, 12);
});

test("buildDigestEntries emits features only, oldest first", () => {
  const entries = buildDigestEntries([
    ticket({ uniqueIndex: 1, title: "Board picker", releasedAt: day("2026-10-20") }),
    ticket({ uniqueIndex: 2, title: "Wide cards scroll", kind: "fix", releasedAt: day("2026-10-21") }),
    ticket({ uniqueIndex: 3, title: "Search operators", kind: "improvement", releasedAt: day("2026-10-19") }),
    ticket({ uniqueIndex: 4, title: "Account shortcut", releasedAt: day("2026-10-18") }),
  ]);

  assert.deepEqual(
    entries.map((entry) => [entry.title, entry.ticketIds]),
    [
      ["Account shortcut", [4]],
      ["Board picker", [1]],
    ],
  );
  assert.equal(DIGEST_VERSION, 6);
  assert.equal(MAX_CATCHUP_TOPIC_ENTRIES, 10);
});

test("buildDigestEntries posts nothing when only fixes and improvements shipped", () => {
  assert.deepEqual(
    buildDigestEntries([
      ticket({ uniqueIndex: 1, kind: "fix" }),
      ticket({ uniqueIndex: 2, kind: "improvement" }),
    ]),
    [],
  );
});

test("entrySummary drops the internal flag link and the ticket template fields", () => {
  assert.equal(
    entrySummary(
      "<p>Flag: <a href=\"https://app.hypertask.ai/admin/flags/htpr-8928\">https://app.hypertask.ai/admin/flags/htpr-8928</a> (Everyone)</p><p><strong>What&#x27;s wrong or wanted:</strong> Ctrl+E on a whole-column selection should empty the column instantly.</p>",
    ),
    "Ctrl+E on a whole-column selection should empty the column instantly.",
  );
  assert.equal(
    entrySummary("<p>Flag: Everyone</p><p>Problem: creating a task from AI chat takes too long.</p>"),
    "Creating a task from AI chat takes too long.",
  );
  assert.equal(
    entrySummary(
      "<p>Flag: (Everyone)</p><p>What&#x27;s wrong or wanted: The ticket ID left the properties column.</p>",
    ),
    "The ticket ID left the properties column.",
  );
  assert.equal(
    entrySummary(
      "<p>Flag: (Owner + QA) when released.</p><p>Problem: page search only matches exact words.</p>",
    ),
    "Page search only matches exact words.",
  );
  assert.equal(entrySummary("<p>Why.</p>"), "");
});

test("entrySummary drops a bare link, including an admin flag link with no label", () => {
  assert.equal(
    entrySummary(
      '<p><a href="https://app.hypertask.ai/admin/flags/htpr-8928">https://app.hypertask.ai/admin/flags/htpr-8928</a></p><p>What&#x27;s wrong or wanted: The ticket ID left the properties column.</p>',
    ),
    "The ticket ID left the properties column.",
  );
  assert.equal(
    entrySummary(
      "<p>https://screencast2.com/gdans.png Instead it currently saves the ticket and opens the ticket with ai chat open.</p>",
    ),
    "Instead it currently saves the ticket and opens the ticket with ai chat open.",
  );
  assert.equal(entrySummary("<p>https://example.invalid/only-a-link</p>"), "");
});

test("entrySummary skips pointer-only and placeholder sentences", () => {
  assert.equal(entrySummary("<p>Follow-up to HTPR-7758.</p>"), "");
  assert.equal(entrySummary("<p>Now Ready to build.</p>"), "");
  assert.equal(entrySummary("<p>See HTPR-1.</p>"), "");
  assert.equal(
    entrySummary("<p>Follow-up to HTPR-7758.</p><p>The chat window opens the ticket it just created.</p>"),
    "The chat window opens the ticket it just created.",
  );
});

test("buildDigestEntries skips tickets without a usable description", () => {
  const entries = buildDigestEntries([
    ticket({ uniqueIndex: 1, title: "Chat creates tickets", description: "<p>Why.</p>" }),
    ticket({ uniqueIndex: 2, title: "Board picker", description: "<p>Pick a board from the header.</p>" }),
  ]);

  assert.deepEqual(
    entries.map((entry) => entry.title),
    ["Board picker"],
  );
});

test("toShippedTickets keeps released work and drops internal or reverted tickets", () => {
  const rows = [
    row(),
    row({ task: { uniqueIndex: 9002, taskLabels: [{ label: { value: "CI" } }] } }),
    row({ task: { uniqueIndex: 9003, taskLabels: [{ label: { value: "agent-fleet" } }] } }),
    row({ task: { uniqueIndex: 9007, taskLabels: [{ label: { value: "ai-feedback" } }] } }),
    row({ task: { uniqueIndex: 9008, title: "Agent feedback, friction: CLI call failed" } }),
    row({ task: { uniqueIndex: 9004, section: "Flag: Off" } }),
    row({ task: { uniqueIndex: 9005, deletedAt: new Date() } }),
    row({ timestamp: day("2026-11-05"), task: { uniqueIndex: 9006, taskLabels: [{ label: { value: "Bug" } }] } }),
  ];

  assert.deepEqual(
    toShippedTickets(rows).map((entry) => [entry.uniqueIndex, entry.kind]),
    [[9001, "feature"]],
  );
});

test("toShippedTickets keeps the first release event and drops reverted work", () => {
  const tickets = toShippedTickets([
    row({ timestamp: day("2026-10-30") }),
    row({ timestamp: day("2026-11-04") }),
  ]);
  assert.equal(tickets.length, 1);
  assert.equal(tickets[0].releasedAt.toISOString(), day("2026-10-30").toISOString());
  assert.deepEqual(RELEASE_SECTION_TITLES, ["Flag: Everyone", "No Flag"]);
  assert.equal(toShippedTickets([row({ task: { section: "Done" } })]).length, 1);
  assert.equal(toShippedTickets([row({ task: { section: "Flag: Off" } })]).length, 0);
});

test("toShippedTickets drops flags retired into No Flag, whatever the row order", () => {
  for (const from of ["Flag: Only Me + QA", "Flag: Off"]) {
    const moved = row({ from, task: { section: "No Flag" } });
    const sitting = row({ task: { section: "No Flag" } });
    assert.deepEqual(toShippedTickets([moved, sitting]), [], from);
    assert.deepEqual(toShippedTickets([sitting, moved]), [], from);
  }
  assert.equal(toShippedTickets([row({ from: "QA", task: { section: "No Flag" } })]).length, 1);
  assert.equal(toShippedTickets([row({ from: "Flag: Only Me + QA" })]).length, 1);
});

test("toShippedTickets drops No Flag tickets with a non-release flag label", () => {
  const labelled = (section: string, value: string) =>
    toShippedTickets([
      row({ task: { section, taskLabels: [{ label: { value: "FEATURE 💎" } }, { label: { value } }] } }),
    ]).length;
  for (const value of ["flag:qa-only", "flag:off", "flag:internal", "flag:owner-only"]) {
    assert.equal(labelled("No Flag", value), 0, value);
  }
  assert.equal(labelled("No Flag", "flag:everyone"), 1);
  assert.equal(labelled("Flag: Everyone", "flag:qa-only"), 1);
});

test("isInternalLabel recognises engineering labels only", () => {
  for (const label of ["CI", "agent-fleet", "Cursor runners 6 Nov", "MCP", "api", "CLI"]) {
    assert.equal(isInternalLabel(label), true, label);
  }
  for (const label of ["FEATURE 💎", "Security", "flag:qa-only"]) {
    assert.equal(isInternalLabel(label), false, label);
  }
});

const FEATURE = "FEATURE 💎";

const endUserFeatures: [string, string[]][] = [
  ["Sticky note colours", [FEATURE]],
  ["Sign in with a passkey", [FEATURE, "Security"]],
  ["Share a board by link", [FEATURE, "flag:qa-only"]],
  ["[FEATURE] Keyboard shortcut to switch accounts", []],
  ["HTPR-1234 [FEATURE] Keyboard shortcut to switch accounts", []],
];

const everythingElse: [string, string[]][] = [
  ["Sticky note colours", []],
  ["Sticky note colours", ["Bug"]],
  ["Sticky note colours", [FEATURE, "Bug"]],
  ["[FEATURE] Sticky note colours", ["Bug"]],
  ["Sticky note colours", ["IMPROVEMENT ⚒️"]],
  ...["BUGFIX", "BUG", "FIX", "IMPROVE", "REFACTOR", "INFRA", "SPEED", "SECURITY", "CI", "QA", "DOCS", "CHORE", "TEST"].flatMap(
    (tag): [string, string[]][] => [
      [`[${tag}] Sticky note colours`, []],
      [`[${tag}] Sticky note colours`, [FEATURE]],
      [`HTPR-1234 [${tag}] Sticky note colours`, [FEATURE]],
      [`[FEATURE] [${tag}] Sticky note colours`, []],
    ],
  ),
  ...["MCP", "api", "CLI", "AI Code Enablement", "Agent Features", "Agent-first 🤖", "refactor", "wasted runs"].map(
    (label): [string, string[]] => ["[FEATURE] Sticky note colours", [FEATURE, label]],
  ),
  ...[
    "Agent feedback, friction: call failed",
    "Sync OpenAPI entries",
    "Enforce mandatory route wrapper via ESLint rule",
    "Add formal TLA+ verification model",
    "Adopt branded core domain IDs across six library modules",
    "Weekly verification skill upkeep",
    "Desktop auto-updater",
    "Use direct Google API credits",
    "Use direct Anthropic credits",
    "Unify board label schemas across REST and MCP",
    "AI model watch new classes [modelwatchrollup-2026-10-25]",
    "New classes [modelwatchrollup-2026-10-25]",
    "Automatically update AI chat models daily and ship missed provider updates",
  ].map((title): [string, string[]] => [title, [FEATURE]]),
];

test("isEndUserFeature accepts labelled and tagged end-user features", () => {
  for (const [title, labels] of endUserFeatures) {
    assert.equal(isEndUserFeature(title, labels), true, `${title} ${labels.join()}`);
  }
});

test("isEndUserFeature rejects untagged, non-feature and internal work", () => {
  for (const [title, labels] of everythingElse) {
    assert.equal(isEndUserFeature(title, labels), false, `${title} ${labels.join()}`);
  }
});

test("digestUntil reads the cursor marker and ignores junk", () => {
  assert.equal(
    digestUntil({ digest: { until: "2026-10-22T07:00:00.000Z" } })?.toISOString(),
    "2026-10-22T07:00:00.000Z",
  );
  assert.equal(digestUntil({ title: "No marker" }), null);
  assert.equal(digestUntil({ digest: { until: "not-a-date" } }), null);
  assert.equal(digestUntil(null), null);
});

test("isOutdatedDigest flags only digest posts below the current version", () => {
  assert.equal(isOutdatedDigest({ digest: { version: 5 } }, 6), true);
  assert.equal(isOutdatedDigest({ digest: {} }, 6), true);
  assert.equal(isOutdatedDigest({ digest: { version: "6" } }, 6), true);
  assert.equal(isOutdatedDigest({ digest: { version: 6 } }, 6), false);
  assert.equal(isOutdatedDigest({ digest: { version: 7 } }, 6), false);
  assert.equal(isOutdatedDigest({ title: "Written by hand" }, 6), false);
  assert.equal(isOutdatedDigest(null, 6), false);
});

test("entrySummary drops chat mentions, decision notes and flag prose", () => {
  assert.equal(
    entrySummary("<p>@HT Product Lead Turn adaptive thinking off by default. Chat titles cap at 64 tokens.</p>"),
    "Turn adaptive thinking off by default.",
  );
  assert.equal(
    entrySummary(
      '<p>Flag: <a href="https://app.hypertask.ai/admin/flags/htpr-9017">https://app.hypertask.ai/admin/flags/htpr-9017</a> (Everyone) <a href="https://app.hypertask.ai/admin/flags/htpr-9017">Smart page search</a> — Everyone when released.</p><p><strong>What&#x27;s wrong or wanted:</strong> Page search only matches exact words.</p>',
    ),
    "Page search only matches exact words.",
  );
  assert.equal(
    entrySummary(
      "<p>What&#x27;s wrong or wanted: Let an agent be the waiting person on a ticket.</p><p>I think that would really help.</p>",
    ),
    "Let an agent be the waiting person on a ticket.",
  );
  assert.equal(
    entrySummary("<p>New dashboard for teams \u2014 Owner + QA when released.</p>"),
    "New dashboard for teams.",
  );
  assert.equal(
    entrySummary("<p>@HT Product Lead: Turn adaptive thinking off by default.</p>"),
    "Turn adaptive thinking off by default.",
  );
  assert.equal(
    entrySummary("<p>@Tom Fix the sidebar so it stops covering cards.</p>"),
    "Fix the sidebar so it stops covering cards.",
  );
  assert.equal(
    entrySummary("<p>@Tom Update AI model picker defaults.</p>"),
    "Update AI model picker defaults.",
  );
  assert.equal(
    entrySummary("<p>@Tom Investigate the slow board load on large boards.</p>"),
    "Investigate the slow board load on large boards.",
  );
  assert.equal(
    entrySummary("<p>@Valentin Yeo Restore the archived column on old boards.</p>"),
    "Restore the archived column on old boards.",
  );
});

test("entryTitle drops a ticket reference in brackets", () => {
  assert.equal(
    entryTitle("[INFRA] Pages: remove the old one-ticket field (migration step 2 of HTPR-7298)"),
    "Pages: remove the old one-ticket field",
  );
});

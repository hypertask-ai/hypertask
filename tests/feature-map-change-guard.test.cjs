const assert = require("node:assert/strict");
const { execFileSync, spawnSync } = require("node:child_process");
const { mkdtempSync, mkdirSync, rmSync, writeFileSync } = require("node:fs");
const { tmpdir } = require("node:os");
const path = require("node:path");
const test = require("node:test");

const script = path.join(__dirname, "../.github/scripts/feature-map-change-guard.mjs");
const folder = ".claude/skills/verify-qa/reference/feature-map";

const load = () => import(script);

function git(repo, args) {
  return execFileSync("git", args, { cwd: repo, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
}

function fixture(t) {
  const root = mkdtempSync(path.join(tmpdir(), "feature-map-guard-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  git(root, ["init", "-b", "production"]);
  git(root, ["config", "user.email", "fixture@example.invalid"]);
  git(root, ["config", "user.name", "Fixture"]);
  const commit = (files, message) => {
    for (const [name, text] of Object.entries(files)) {
      mkdirSync(path.dirname(path.join(root, name)), { recursive: true });
      writeFileSync(path.join(root, name), text);
    }
    git(root, ["add", "."]);
    git(root, ["commit", "-m", message]);
    return git(root, ["rev-parse", "HEAD"]).trim();
  };
  return { root, commit };
}

test("reads the tag from a PR title", async () => {
  const { tagOf } = await load();
  assert.equal(tagOf("HTPR-1 [FEATURE] Add maps"), "FEATURE");
  assert.equal(tagOf("HTPR-1 [IMPROVE] Faster maps"), "IMPROVE");
  assert.equal(tagOf("HTPR-1 [BUGFIX] Broken map"), "BUGFIX");
  assert.equal(tagOf("Loose PR title"), null);
});

test("only app and component source counts as user-facing", async () => {
  const { isUserFacing } = await load();
  assert.equal(isUserFacing("src/app/settings/page.tsx"), true);
  assert.equal(isUserFacing("src/components/Editor.tsx"), true);
  assert.equal(isUserFacing("src/lib/flags/definitions/htpr-1-x.ts"), false);
  assert.equal(isUserFacing("src/app/settings/page.test.tsx"), false);
  assert.equal(isUserFacing("src/app/__tests__/settings.tsx"), false);
  assert.equal(isUserFacing("docs/ci.md"), false);
});

test("unenforced tags and non user-facing changes pass", async () => {
  const { evaluate } = await load();
  const changedFiles = ["src/app/settings/page.tsx"];
  for (const title of ["HTPR-1 [INFRA] Move settings", "HTPR-1 [CHORE] Move settings"]) {
    const result = evaluate({ title, changedFiles, mapPages: [], existingMapPages: [] });
    assert.equal(result.enforced, false, title);
    assert.equal(result.ok, true, title);
  }
  assert.equal(evaluate({ title: "HTPR-1 [FEATURE] Docs only", changedFiles: ["docs/ci.md"], mapPages: [] }).ok, true);
});

const settingsPage = { status: "H", path: `${folder}/settings.md`, text: "# Settings\n\n`src/app/settings/page.tsx`\n" };
const billingPage = { status: "H", path: `${folder}/billing.md`, text: "# Billing\n\n`src/app/billing/page.tsx`\n" };

function folderPattern(mapFolder) {
  return new RegExp(mapFolder.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
}

test("a refactor or bugfix inside a mapped area passes without touching the map", async () => {
  const { evaluate } = await load();
  for (const tag of ["REFACTOR", "BUGFIX", "POLISH", "CLEANUP"]) {
    const result = evaluate({
      title: `HTPR-1 [${tag}] Tidy settings`,
      changedFiles: ["src/app/settings/page.tsx"],
      mapPages: [],
      existingMapPages: [settingsPage],
    });
    assert.equal(result.ok, true, tag);
    assert.equal(result.coverage, true, tag);
    assert.deepEqual(result.areas, ["src/app/settings"], tag);
  }
});

test("a refactor or bugfix on an unmapped area fails and names the area and the fix", async () => {
  const { evaluate, formatFailure, mapFolder } = await load();
  for (const tag of ["REFACTOR", "BUGFIX", "POLISH", "CLEANUP"]) {
    const result = evaluate({
      title: `HTPR-1 [${tag}] Rework the widget`,
      changedFiles: ["src/components/UnmappedWidget/Foo.tsx"],
      mapPages: [],
      existingMapPages: [settingsPage, billingPage],
    });
    assert.equal(result.ok, false, tag);
    assert.deepEqual(result.areas, ["src/components/UnmappedWidget"], tag);
    assert.match(result.reasons.join(" "), /uncovered areas: src\/components\/UnmappedWidget/, tag);
    const message = formatFailure(result);
    assert.match(message, /src\/components\/UnmappedWidget/, tag);
    assert.match(message, folderPattern(mapFolder), tag);
    assert.match(message, /Fix: add a feature-map page/, tag);
  }
});

test("an existing page for another area does not cover a refactor", async () => {
  const { evaluate } = await load();
  const result = evaluate({
    title: "HTPR-1 [REFACTOR] Tidy settings",
    changedFiles: ["src/app/settings/page.tsx"],
    mapPages: [],
    existingMapPages: [billingPage],
  });
  assert.equal(result.ok, false);
  assert.match(result.reasons.join(" "), /src\/app\/settings/);
});

test("a citation with a line range covers the file it names", async () => {
  const { evaluate } = await load();
  const result = evaluate({
    title: "HTPR-1 [REFACTOR] Tidy the calendar",
    changedFiles: ["src/app/calendar/page.tsx"],
    mapPages: [],
    existingMapPages: [{ status: "H", path: `${folder}/calendar.md`, text: "`src/app/calendar/page.tsx:15-28`\n" }],
  });
  assert.equal(result.ok, true);
  assert.deepEqual(result.areas, ["src/app/calendar"]);
});

test("a refactor or bugfix on non user-facing files passes", async () => {
  const { evaluate } = await load();
  const changedFiles = ["src/lib/flags/definitions/htpr-1-x.ts", "scripts/check-thing.mjs", "tests/thing.test.cjs", "src/app/settings/page.test.tsx"];
  for (const tag of ["REFACTOR", "BUGFIX", "POLISH", "CLEANUP"]) {
    const result = evaluate({ title: `HTPR-1 [${tag}] Move helpers`, changedFiles, mapPages: [], existingMapPages: [] });
    assert.equal(result.ok, true, tag);
    assert.deepEqual(result.areas, [], tag);
  }
});

test("coverage falls back to the pull request pages when the caller passes no existing pages", async () => {
  const { evaluate } = await load();
  assert.equal(evaluate({ title: "HTPR-1 [REFACTOR] Tidy settings", changedFiles: ["src/app/settings/page.tsx"], mapPages: [settingsPage] }).ok, true);
  assert.equal(evaluate({ title: "HTPR-1 [REFACTOR] Tidy settings", changedFiles: ["src/app/settings/page.tsx"], mapPages: [] }).ok, false);
});

test("a refactor cannot stand on the map page it deletes", async () => {
  const { evaluate } = await load();
  const result = evaluate({
    title: "HTPR-1 [REFACTOR] Tidy settings",
    changedFiles: ["src/app/settings/page.tsx", `${folder}/settings.md`],
    mapPages: [{ status: "D", path: `${folder}/settings.md`, text: "" }],
    existingMapPages: [settingsPage],
  });
  assert.equal(result.ok, false);
  assert.match(result.reasons.join(" "), /src\/app\/settings/);
});

test("a feature or improvement still needs its own map edit", async () => {
  const { evaluate } = await load();
  for (const tag of ["FEATURE", "IMPROVE"]) {
    const result = evaluate({
      title: `HTPR-1 [${tag}] Add settings`,
      changedFiles: ["src/app/settings/page.tsx"],
      mapPages: [],
      existingMapPages: [settingsPage],
    });
    assert.equal(result.ok, false, tag);
    assert.match(result.reasons.join(" "), /no feature-map page was added or edited/, tag);
  }
});

test("PR 4167 class: a refactor of an unmapped screen fails", async () => {
  const { evaluate } = await load();
  const result = evaluate({
    title: "HTPR-9965 [REFACTOR] Tidy the mention list",
    changedFiles: ["src/components/UnmappedWidget/Foo.tsx"],
    mapPages: [],
    existingMapPages: [],
  });
  assert.equal(result.ok, false);
  assert.match(result.reasons.join(" "), /src\/components\/UnmappedWidget/);
});

test("a feature with no map page fails and names the folder", async () => {
  const { evaluate, formatFailure, mapFolder } = await load();
  const result = evaluate({ title: "HTPR-1 [FEATURE] Add settings", changedFiles: ["src/app/settings/page.tsx"], mapPages: [] });
  assert.equal(result.ok, false);
  assert.deepEqual(result.areas, ["src/app/settings"]);
  const message = formatFailure(result);
  assert.match(message, folderPattern(mapFolder));
  assert.match(message, /src\/app\/settings/);
});

test("a map page that cites the area passes", async () => {
  const { evaluate } = await load();
  const result = evaluate({
    title: "HTPR-1 [IMPROVE] Faster settings",
    changedFiles: ["src/app/settings/page.tsx", `${folder}/settings.md`],
    mapPages: [{ status: "M", path: `${folder}/settings.md`, text: "# Settings\n\n`src/app/settings/page.tsx`\n" }],
  });
  assert.equal(result.ok, true);
  assert.deepEqual(result.pages, [`${folder}/settings.md`]);
});

test("a map page for a different area still fails", async () => {
  const { evaluate } = await load();
  const result = evaluate({
    title: "HTPR-1 [FEATURE] Add settings",
    changedFiles: ["src/app/settings/page.tsx"],
    mapPages: [{ status: "M", path: `${folder}/billing.md`, text: "# Billing\n\n`src/app/billing/page.tsx`\n" }],
  });
  assert.equal(result.ok, false);
  assert.match(result.reasons.join(" "), /src\/app\/settings/);
});

test("an unchanged file in the same area does not cover the change", async () => {
  const { evaluate } = await load();
  const changedFiles = ["src/app/chat/Chat.tsx", `${folder}/chat.md`];
  const title = "HTPR-1 [FEATURE] Add chat";
  const page = { status: "M", path: `${folder}/chat.md` };
  const miss = evaluate({ title, changedFiles, mapPages: [{ ...page, text: "`src/app/chat/page.tsx`\n" }] });
  const area = evaluate({ title, changedFiles, mapPages: [{ ...page, text: "`src/app/chat`\n" }] });
  const file = evaluate({ title, changedFiles, mapPages: [{ ...page, text: "`src/app/chat/Chat.tsx`\n" }] });
  assert.equal(miss.ok, false);
  assert.equal(area.ok, true);
  assert.equal(file.ok, true);
});

test("a citation to another area's changed file does not cover this area", async () => {
  const { evaluate } = await load();
  const result = evaluate({
    title: "HTPR-1 [FEATURE] Add settings",
    changedFiles: ["src/app/settings/page.tsx", "src/components/Editor.tsx", `${folder}/settings.md`],
    mapPages: [{ status: "M", path: `${folder}/settings.md`, text: "# Settings\n\n`src/app/settings/page.tsx`\n" }],
  });
  assert.equal(result.ok, false);
  assert.match(result.reasons.join(" "), /uncovered areas: src\/components/);
});

test("editing only the map index or a generated row fails", async () => {
  const { evaluate } = await load();
  for (const pagePath of [`${folder}/INDEX.md`, `${folder}/rows/settings.md`]) {
    const result = evaluate({
      title: "HTPR-1 [FEATURE] Add settings",
      changedFiles: ["src/app/settings/page.tsx"],
      mapPages: [{ status: "M", path: pagePath, text: "| Settings | `src/app/settings/page.tsx` |\n" }],
    });
    assert.equal(result.ok, false, pagePath);
    assert.match(result.reasons.join(" "), /no feature-map page was added or edited/);
  }
});

test("real feature PR 3182 has no map entry and fails", async () => {
  const { evaluate } = await load();
  const changedFiles = [
    "src/components/PageComponents/Kanban/HeaderComponents/ShellViewControls.tsx",
    "src/components/PageComponents/Kanban/TableView/TableView.tsx",
  ];
  const result = evaluate({ title: "HTPR-8974 [FEATURE] Choose table groups and tags", changedFiles, mapPages: [] });
  assert.equal(result.ok, false);
  assert.deepEqual(result.areas, ["src/components/PageComponents"]);
});

test("real feature PR 3302 edits its map page and passes", async () => {
  const { evaluate } = await load();
  const changedFiles = [
    `${folder}/boards-and-views.md`,
    "src/components/PageComponents/Kanban/HeaderComponents/ShellViewControls.tsx",
    "src/components/PageComponents/Kanban/TableView/TableView.tsx",
    "src/hooks/Homepage/Views/useKanbanViews.ts",
    "tests/htpr-8974-table-groups.test.ts",
  ];
  const text = "# Boards and views\n\n`src/components/PageComponents/Kanban/TableView/TableView.tsx`\n";
  const result = evaluate({ title: "HTPR-8974 [FEATURE] Add missing table group actions", changedFiles, mapPages: [{ status: "M", path: `${folder}/boards-and-views.md`, text }] });
  assert.equal(result.ok, true);
});

test("reads the real diff and map contents from git", async t => {
  const { root, commit } = fixture(t);
  const base = commit({ "src/app/settings/page.tsx": "export default 1;\n" }, "base");
  const head = commit({
    "src/app/settings/page.tsx": "export default 2;\n",
    [`${folder}/settings.md`]: "# Settings\n\n`src/app/settings/page.tsx`\n",
  }, "change");
  const { readChange, evaluate } = await load();
  const change = readChange(base, head, root);
  assert.deepEqual(change.changedFiles.sort(), ["src/app/settings/page.tsx", `${folder}/settings.md`].sort());
  assert.equal(evaluate({ title: "HTPR-1 [IMPROVE] Settings", ...change }).ok, true);
  assert.equal(evaluate({ title: "HTPR-1 [FEATURE] Settings", changedFiles: change.changedFiles, mapPages: [] }).ok, false);
});

test("the command exits non-zero and prints the fix", async t => {
  const { root, commit } = fixture(t);
  const base = commit({ "src/app/settings/page.tsx": "export default 1;\n" }, "base");
  const head = commit({ "src/app/settings/page.tsx": "export default 2;\n" }, "change");
  const run = spawnSync(process.execPath, [script, base, head, "HTPR-1 [FEATURE] Add settings"], { cwd: root, encoding: "utf8" });
  assert.equal(run.status, 1);
  assert.match(run.stdout, /Map folder: \.claude\/skills\/verify-qa\/reference\/feature-map\//);
  assert.match(run.stdout, /src\/app\/settings/);
});

test("reads existing map pages at a ref and overlays the pull request pages", async t => {
  const { root, commit } = fixture(t);
  const base = commit({ "src/app/billing/page.tsx": "export default 1;\n" }, "base");
  const head = commit({
    "src/app/settings/page.tsx": "export default 1;\n",
    [`${folder}/settings.md`]: "# Settings\n\n`src/app/settings/page.tsx`\n",
  }, "add settings page");
  const { mapPagesAt } = await load();
  assert.deepEqual(mapPagesAt(base, { cwd: root }), []);
  const pages = mapPagesAt(base, { cwd: root, changedPages: [{ status: "M", path: `${folder}/settings.md`, text: "# Settings\n\n`src/app/settings/page.tsx`\n" }] });
  assert.deepEqual(pages.map(page => page.path), [`${folder}/settings.md`]);
  assert.deepEqual(mapPagesAt(head, { cwd: root }).map(page => page.path), [`${folder}/settings.md`]);
});

test("the command passes a refactor inside a mapped area and fails an unmapped one", async t => {
  const { root, commit } = fixture(t);
  const base = commit({
    "src/app/settings/page.tsx": "export default 1;\n",
    [`${folder}/settings.md`]: "# Settings\n\n`src/app/settings/page.tsx`\n",
  }, "base");
  const mapped = commit({ "src/app/settings/page.tsx": "export default 2;\n" }, "mapped refactor");
  const unmapped = commit({ "src/components/UnmappedWidget/Foo.tsx": "export default 1;\n" }, "unmapped refactor");
  const { main } = await load();
  assert.equal(main([base, mapped, "HTPR-1 [REFACTOR] Tidy settings"], root), 0);
  assert.equal(main([base, unmapped, "HTPR-1 [REFACTOR] Rework the widget"], root), 1);
  assert.equal(main([base, unmapped, "HTPR-1 [INFRA] Rework the widget"], root), 0);
});

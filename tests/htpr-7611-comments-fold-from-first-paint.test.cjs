const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const { loadModule } = require("./helpers/loadModule.cjs");

const root = path.resolve(__dirname, "..");
const read = (file) => fs.readFileSync(path.join(root, file), "utf8");
const globalStatesFile = "src/hooks/Task Detail/useTaskDetailGlobalStates.ts";
const commentsHookFile = "src/hooks/Task Detail/CommentAndDescriptionHooks/useCommentAndDescriptions.ts";

const { commentsStackedSetting } = loadModule("src/lib/taskDetailCommentsStacked.ts");
const { processComments } = loadModule("src/utils/helperFunctions/TaskDetail/index.ts", {
  "@/models/model": {},
  "@/utils/htmlEscape": { escapeHtml: (value) => value },
  "@/lib/richText/replyQuote": { REPLY_QUOTE_DATA_ATTRIBUTE: "data-reply-quote" },
});

const userId = 985;
const thread = [1, 2, 3, 4, 5, 6].map((id) => ({ id, seen: [userId] }));
const defaultPreferences = { loaded: false, stacked: false };

function foldedMap({ serverStacked, preferences = defaultPreferences, hash = "", newCommentIds = [] }) {
  const stacked = commentsStackedSetting({
    foldFromFirstPaint: true,
    preferencesLoaded: preferences.loaded,
    serverStacked,
    preferenceStacked: preferences.stacked,
  });
  return processComments(thread, userId, stacked, hash, newCommentIds);
}

const serverMap = processComments(thread, userId, true, "");

test("folded comments stay folded before the saved settings arrive", () => {
  assert.deepEqual(foldedMap({ serverStacked: true }), serverMap);
  assert.deepEqual(Object.values(serverMap), [true, true, true, true, true, false]);
});

test("the saved setting arriving with the same value changes nothing, so the thread does not move", () => {
  const before = foldedMap({ serverStacked: true });
  const after = foldedMap({ serverStacked: true, preferences: { loaded: true, stacked: true } });
  assert.deepEqual(after, before);
});

test("switching folding off in settings unfolds the thread once the settings are loaded", () => {
  assert.deepEqual(Object.values(foldedMap({ serverStacked: true, preferences: { loaded: true, stacked: false } })), [false, false, false, false, false, false]);
});

test("a page with no server setting keeps reading the user's preference", () => {
  assert.equal(commentsStackedSetting({ foldFromFirstPaint: true, preferencesLoaded: false, serverStacked: undefined, preferenceStacked: true }), true);
  assert.equal(commentsStackedSetting({ foldFromFirstPaint: true, preferencesLoaded: false, serverStacked: undefined, preferenceStacked: false }), false);
});

test("new comments and a #comment link still open on first paint", () => {
  assert.equal(foldedMap({ serverStacked: true, newCommentIds: [2] })[1], false);
  assert.equal(foldedMap({ serverStacked: true, hash: "#comment-2" })[2], false);
});

test("the ticket hook reads the folded setting through the helper", () => {
  const source = read(globalStatesFile);
  assert.match(source, /flagLoaded: true,/);
  assert.match(source, /flagOn: true,/);
  assert.match(source, /serverFlagOn: stack\?\.foldCommentsFromFirstPaint,/);
  assert.match(source, /foldFromFirstPaint: foldCommentsFromFirstPaint,/);
  assert.match(source, /serverStacked: stack\?\.stack,/);
  assert.match(source, /preferencesLoaded: userPreferencesLoadedAt > 0,/);
  assert.match(source, /stackData: commentsStacked,/);
});

test("the first seen pass uses the same setting without adding a dependency that would repeat the seen request", () => {
  const source = read(commentsHookFile);
  assert.match(source, /commentsStackedRef\.current = foldCommentsFromFirstPaint \? stackData : undefined;/);
  assert.match(source, /commentsStackedRef\.current \?\? stack_\?\.stack,/);
  const updateSeen = source.slice(source.indexOf("const updateSeen = useCallback"), source.indexOf("const updateStackFromSidebar"));
  const deps = updateSeen.slice(updateSeen.lastIndexOf("}, ["));
  assert.doesNotMatch(deps, /stackData|commentsStacked/);
});

test("the ticket page always resolves folding on, so first paint folds before any flag read", () => {
  const page = read("src/app/detail/[...slug]/page.tsx");
  assert.match(page, /Promise\.resolve\(true\),/);
  assert.match(page, /stack=\{\{ stack, foldCommentsFromFirstPaint \}\}/);
});

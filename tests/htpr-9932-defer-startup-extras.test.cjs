const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const root = path.resolve(__dirname, "..");
const read = (file) => fs.readFileSync(path.join(root, file), "utf8");

test("TiptapEditor dynamically loads DragHandleTiptap only for editable desktop editors", () => {
  const source = read("src/components/RTE/Components/TiptapEditor.tsx");
  assert.doesNotMatch(source, /import DragHandleTiptap from "\.\/DragHandleTiptap";/);
  assert.match(source, /const DragHandleTiptap = dynamic\(\(\) => import\("\.\/DragHandleTiptap"\), \{ ssr: false \}\);/);
  assert.match(source, /\{isEditable && !isMbl && <DragHandleTiptap editor=\{editor\} \/>\}/);
});

test("Inbox dynamically loads rare modals and keeps the bulk reminder closed until needed", () => {
  const source = read("src/app/inbox/Inbox.tsx");
  assert.doesNotMatch(source, /import InboxZeroSheet from /);
  assert.doesNotMatch(source, /import ManageSplitsModal from /);
  assert.doesNotMatch(source, /import RemindMeInbox from /);
  assert.doesNotMatch(source, /InboxZeroSheet/);
  assert.match(source, /const ManageSplitsModal = dynamic\(\(\) => import\("@\/components\/notifications\/ManageSplitsModal"\), \{ ssr: false \}\);/);
  assert.match(source, /const RemindMeInbox = dynamic\(\(\) => import\("@\/components\/notifications\/inboxSplit\/RemindMeInbox"\), \{ ssr: false \}\);/);
  assert.match(source, /\{selectedIdsArray\.length > 0 && \(\s*<div className="relative group">[\s\S]*?<RemindMeInbox/);
});

test("PostHogAnalytics omits session replay extensions when recording is disabled", () => {
  const source = read("src/components/Analytics/PostHogAnalytics.tsx");
  const init = source.slice(source.indexOf("posthog.init(key, {"), source.indexOf("disable_surveys: true,"));
  assert.ok(init.length > 0);
  assert.doesNotMatch(init, /\.\.\.SessionReplayExtensions/);
  assert.match(init, /\.\.\.extensionBundles\.ErrorTrackingExtensions/);
  assert.match(init, /\.\.\.extensionBundles\.AnalyticsExtensions/);
  assert.match(init, /\.\.\.\(sessionReplayExtensions \?\? \{\}\)/);
  assert.match(source, /const sessionReplayExtensions = recordsSessions\(identity, persistenceRef\.current\)\s*\?\s*extensionBundles\.SessionReplayExtensions\s*:\s*null;/);
  assert.match(source, /if \(!recordsSessions\(identity, persistence\)\) return;/);
  assert.match(source, /ensureSessionReplayExtensions\(posthog\)\s*\.then\(\(\) => posthog\.startSessionRecording\(\)\)/);
  assert.equal((source.match(/startSessionRecordingWhenAllowed\(posthog, identity, /g) ?? []).length, 2);
});

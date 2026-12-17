const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { definitions } = require("./helpers/flag-files.cjs");
const { stubFlags } = require("./helpers/flags.cjs");

const root = path.resolve(__dirname, "..");
const read = (file) => fs.readFileSync(path.join(root, file), "utf8");
const FLAG = "htpr-9932-defer-startup-extras";

test("the defer startup extras flag registers as an owner and QA improvement", async () => {
  const definition = definitions().find((item) => item.key === FLAG);
  assert.ok(definition);
  assert.equal(definition.defaultMode, "OWNER_AND_QA");
  assert.equal(definition.kind, "improvement");
  assert.equal(definition.shippedOn, "2026-12-16");
  assert.equal(definition.releaseRisk.risk, "small");
  assert.ok(definition.description.length > 0);
  assert.ok(definition.releaseRisk.reason.length > 0);
  const flags = stubFlags({ [FLAG]: true });
  assert.equal(await flags.isFeatureEnabled(FLAG), true);
});

test("TiptapEditor dynamically loads DragHandleTiptap only for editable desktop editors behind the flag", () => {
  const source = read("src/components/RTE/Components/TiptapEditor.tsx");
  assert.doesNotMatch(source, /import DragHandleTiptap from "\.\/DragHandleTiptap";/);
  assert.match(source, /const DragHandleTiptap = dynamic\(\(\) => import\("\.\/DragHandleTiptap"\), \{ ssr: false \}\);/);
  assert.match(source, /const deferStartupExtras = useFlag\(HTPR_9932_DEFER_STARTUP_EXTRAS_FLAG\);/);
  assert.match(source, /\{deferStartupExtras\s*\?\s*isEditable && !isMbl && <DragHandleTiptap editor=\{editor\} \/>\s*:\s*isEditable && <DragHandleTiptap editor=\{editor\} \/>\}/);
});

test("Inbox dynamically loads rare modals and keeps the bulk reminder closed until needed behind the flag", () => {
  const source = read("src/app/inbox/Inbox.tsx");
  assert.doesNotMatch(source, /import InboxZeroSheet from /);
  assert.doesNotMatch(source, /import ManageSplitsModal from /);
  assert.doesNotMatch(source, /import RemindMeInbox from /);
  assert.match(source, /const InboxZeroSheet = dynamic\(\(\) => import\("@\/components\/notifications\/InboxZeroSheet"\), \{ ssr: false \}\);/);
  assert.match(source, /const ManageSplitsModal = dynamic\(\(\) => import\("@\/components\/notifications\/ManageSplitsModal"\), \{ ssr: false \}\);/);
  assert.match(source, /const RemindMeInbox = dynamic\(\(\) => import\("@\/components\/notifications\/inboxSplit\/RemindMeInbox"\), \{ ssr: false \}\);/);
  assert.match(source, /const deferStartupExtras = useFlag\(HTPR_9932_DEFER_STARTUP_EXTRAS_FLAG\);/);
  assert.match(source, /\{\(!deferStartupExtras \|\| selectedIdsArray\.length > 0\) && \(/);
  assert.match(source, /deferStartupExtras=\{deferStartupExtras\}/);
});

test("PostHogAnalytics omits session replay extensions when recording is disabled and the flag is enabled", () => {
  const source = read("src/components/Analytics/PostHogAnalytics.tsx");
  const layout = read("src/app/layout.tsx");
  assert.match(source, /const deferStartupExtrasFromContext = useFlag\(HTPR_9932_DEFER_STARTUP_EXTRAS_FLAG\);/);
  assert.match(source, /const effectiveDeferStartupExtras = deferStartupExtras \?\? deferStartupExtrasFromContext;/);
  assert.match(source, /deferStartupExtras\?: boolean;/);
  assert.match(layout, /deferStartupExtras=\{deferStartupExtras\}/);
  assert.match(layout, /import \{[^}]*HTPR_9932_DEFER_STARTUP_EXTRAS_FLAG[^}]*\} from "@\/lib\/flags\/keys";/);
  assert.match(layout, /firstScreen\?\.flags\?\.values\?\.\[HTPR_9932_DEFER_STARTUP_EXTRAS_FLAG\]/);
  assert.match(layout, /shellSeed\?\.flags\?\.values\?\.\[HTPR_9932_DEFER_STARTUP_EXTRAS_FLAG\]/);
  assert.match(layout, /flagSeed\?\.values\?\.\[HTPR_9932_DEFER_STARTUP_EXTRAS_FLAG\]/);
  assert.match(layout, /isFeatureEnabled\(HTPR_9932_DEFER_STARTUP_EXTRAS_FLAG, analyticsSession\?\.id \?\? -1\)/);
  assert.match(layout, /<PostHogAnalytics[\s\S]*deferStartupExtras=\{deferStartupExtras\}/);
  const init = source.slice(source.indexOf("posthog.init(key, {"), source.indexOf("disable_surveys: true,"));
  assert.ok(init.length > 0);
  assert.doesNotMatch(init, /\.\.\.SessionReplayExtensions/);
  assert.match(init, /\.\.\.extensionBundles\.ErrorTrackingExtensions/);
  assert.match(init, /\.\.\.extensionBundles\.AnalyticsExtensions/);
  assert.match(init, /\.\.\.\(sessionReplayExtensions \?\? \{\}\)/);
  assert.match(source, /const sessionReplayExtensions = deferStartupExtrasRef\.current &&\s*!recordsSessions\(identity, persistenceRef\.current\)\s*\?\s*null\s*:\s*extensionBundles\.SessionReplayExtensions;/);
  assert.match(source, /if \(!recordsSessions\(identity, persistence\)\) return;/);
  assert.match(source, /ensureSessionReplayExtensions\(posthog\)\s*\.then\(\(\) => posthog\.startSessionRecording\(\)\)/);
  assert.equal((source.match(/startSessionRecordingWhenAllowed\(posthog, identity, /g) ?? []).length, 2);
});

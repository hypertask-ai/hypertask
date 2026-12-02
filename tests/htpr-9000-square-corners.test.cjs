const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const ts = require("typescript");
const { Linter } = require("eslint");
const { createJiti } = require("jiti");

const root = path.resolve(__dirname, "..");
const jiti = createJiti(__filename, { alias: { "@": path.join(root, "src") } });
const themePreferences = jiti("../src/lib/themePreferences.ts");
const { default: flag, HTPR_9000_SQUARE_CORNERS_FLAG } = jiti("../src/lib/flags/definitions/htpr-9000-square-corners.ts");

const SQUARE = "[.ht-square-corners_&]:rounded-[";
const ROUND_TOKEN = /(?<![\w!\-[:])rounded-(?:full|lg|xl|\[(?:[5-9]|[1-9]\d)px\])(?![\w\-[])/g;

const controls = [
  "src/components/PageComponents/TaskDetail/TaskOptions/CopyTaskButton.tsx",
  "src/components/PageComponents/TaskDetail/TaskOptions/ShareTaskButton.tsx",
  "src/components/PageComponents/TaskDetail/TaskOptions/HTCButton.tsx",
  "src/components/PageComponents/TaskDetail/TaskOptions/MarkTaskAsDone.tsx",
  "src/components/PageComponents/TaskDetail/TaskMovement.tsx",
  "src/components/Buttons/BackButton.tsx",
  "src/app/starred/StarredComp.tsx",
  "src/components/AI_CHAT/ChatHeader.tsx",
  "src/components/AI_CHAT/AI_Tiptap_Container.tsx",
  "src/components/RTE/Components/InlineDraftAiFloat.tsx",
  "src/components/PageComponents/TaskDetail/AI Task Writer/AI_OPTIONS.tsx",
  "src/components/PageComponents/TaskDetail/AI Task Writer/AITaskWriterContainer.tsx",
  "src/components/PageComponents/TaskDetail/CommentAndDescription/CommentContainer/EmojiComponent.tsx",
  "src/components/PageComponents/TaskDetail/CommentAndDescription/DescriptionContainer/BottomRow/DescriptionEmojiComponent.tsx",
  "src/components/Global/MobileHeaderStrip.tsx",
  "src/components/Modals/BoardCreationAssistant/index.tsx",
  "src/components/PageComponents/Kanban/HeaderComponents/ShellViewControls.tsx",
  "src/components/PageComponents/Kanban/TableView/tableViewShared.tsx",
  "src/components/Modals/Settings/SettingsToggle.tsx",
  "src/components/Modals/CustomField/ManageCustomFieldsModal.tsx",
  "src/app/agents/[agentId]/AgentDetailParts.tsx",
  "src/components/PageComponents/TaskDetail/CommentAndDescription/BackgroundTaskAttachments.tsx",
  "src/components/Common/AttachmentsUpload/SingleFileInputPreview.tsx",
  "src/components/Global/MobileFloatingActionButton.tsx",
];

function loadListener(mocks, globals) {
  const exports = {};
  const code = ts.transpileModule(fs.readFileSync(path.join(root, "src/lib/contexts/ThemeListener.tsx"), "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, target: ts.ScriptTarget.ES2020 },
  }).outputText;
  new Function("require", "exports", ...Object.keys(globals), code)((id) => {
    if (Object.hasOwn(mocks, id)) return { __esModule: true, ...mocks[id] };
    throw new Error(`Unexpected import: ${id}`);
  }, exports, ...Object.values(globals));
  return exports.default;
}

function rootClassesAfterListener({ stored, squareCorners, graphite2 = true, dark = false }) {
  const classes = new Set();
  const attributes = {};
  const media = (matches) => ({ matches, addEventListener() {}, removeEventListener() {} });
  const document = {
    cookie: `theme=${stored}`,
    documentElement: {
      classList: {
        [Symbol.iterator]: () => classes.values(),
        contains: (value) => classes.has(value),
        add: (...values) => values.forEach((value) => classes.add(value)),
        remove: (...values) => values.forEach((value) => classes.delete(value)),
        toggle: (value, force) => (force ? classes.add(value) : classes.delete(value)),
      },
      getAttribute: (key) => attributes[key],
      setAttribute: (key, value) => { attributes[key] = value; },
    },
    querySelector: () => null,
  };
  const flags = {
    "htpr-7328-rounded-theme": true,
    "htpr-8054-graphite-2": graphite2,
    [HTPR_9000_SQUARE_CORNERS_FLAG]: squareCorners,
  };
  const listener = loadListener({
    react: { useEffect: (effect) => effect() },
    "@/hooks/useThemeVisibility": { useThemeVisibility: () => ({ restore: false, loaded: true }) },
    "@/hooks/useFlag": { useFlag: (key) => flags[key] === true, useFlagLoaded: () => true },
    "@/lib/flags/keys": { HTPR_7328_ROUNDED_THEME_FLAG: "htpr-7328-rounded-theme" },
    "@/lib/flags/definitions/htpr-8054-graphite-2": { HTPR_8054_GRAPHITE_2_FLAG: "htpr-8054-graphite-2" },
    "@/lib/flags/definitions/htpr-9000-square-corners": { HTPR_9000_SQUARE_CORNERS_FLAG },
    "@/lib/themePreferences": themePreferences,
  }, {
    document,
    window: { matchMedia: (query) => media(query === "(min-width: 768px)" ? true : dark) },
    MutationObserver: class { observe() {} disconnect() {} },
  });
  listener();
  return { classes, theme: attributes["data-theme"] };
}

test("HTPR-9000 ships as a bugfix flag held at Owner + QA for design QA", () => {
  assert.equal(flag.key, "htpr-9000-square-corners");
  assert.equal(flag.kind, "bugfix");
  assert.equal(flag.defaultMode, "OWNER_AND_QA");
});

test("flag on marks Light, AMOLED and Graphite 2 for 4px corners, never the Rounded theme", () => {
  for (const [stored, theme] of [["porcelain", "porcelain"], ["amoled", "amoled"], ["graphite-2", "graphite-2"]]) {
    const on = rootClassesAfterListener({ stored, squareCorners: true });
    assert.equal(on.theme, theme);
    assert.ok(on.classes.has(themePreferences.SQUARE_CORNERS_CLASS), `${theme} should use 4px corners`);
    const off = rootClassesAfterListener({ stored, squareCorners: false });
    assert.equal(off.classes.has(themePreferences.SQUARE_CORNERS_CLASS), false, `${theme} keeps round corners with the flag off`);
  }
  for (const dark of [false, true]) {
    const rounded = rootClassesAfterListener({ stored: "rounded", squareCorners: true, graphite2: false, dark });
    assert.equal(rounded.theme, dark ? "rounded-dark" : "rounded-light");
    assert.equal(rounded.classes.has(themePreferences.SQUARE_CORNERS_CLASS), false);
  }
});

test("every round button, chip, badge, toggle and remove button switches to 4px under the flag", () => {
  for (const file of controls) {
    const source = fs.readFileSync(path.join(root, file), "utf8");
    const round = [...source.matchAll(ROUND_TOKEN)];
    assert.ok(round.length > 0, `${file} has no round control left to cover`);
    for (const match of round) {
      const following = source.slice(match.index + match[0].length, match.index + match[0].length + 1 + SQUARE.length);
      assert.equal(following, ` ${SQUARE}`, `${file}: '${match[0]}' needs ${SQUARE}4px] beside it`);
    }
  }
});

test("the flag-on corner class passes the style-guide radius lint", async () => {
  const { styleGuideLintConfig } = await import("../eslint-local-rules/style-guide.mjs");
  const config = {
    ...styleGuideLintConfig,
    files: ["**/*.tsx"],
    rules: { ...styleGuideLintConfig.rules, "hypertask-style/no-forbidden-utilities": ["error", { ignoreRadiusBaseline: true }] },
  };
  const messages = new Linter().verify(
    '<button className="rounded-full [.ht-square-corners_&]:rounded-[4px]"><span className="rounded-full [.ht-square-corners_&]:rounded-[2px]" /></button>;',
    [config],
    { filename: "src/components/TestComponent.tsx" },
  );
  assert.deepEqual(messages, []);
});

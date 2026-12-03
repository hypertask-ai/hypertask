const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const { loadModule, root } = require("./helpers/loadModule.cjs");

const FLAG = "htpr-9000-square-corners";
const SQUARE_CORNERS_CLASS = "ht-square-corners";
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

function withGlobals(globals, run) {
  const previous = Object.fromEntries(Object.keys(globals).map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  Object.assign(globalThis, globals);
  try {
    return run();
  } finally {
    for (const [key, descriptor] of Object.entries(previous)) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else delete globalThis[key];
    }
  }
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
    [FLAG]: squareCorners,
  };
  return withGlobals({
    document,
    window: { matchMedia: (query) => media(query === "(min-width: 768px)" ? true : dark) },
    MutationObserver: class { observe() {} disconnect() {} },
  }, () => {
    const { default: listener } = loadModule("src/lib/contexts/ThemeListener.tsx", {
      react: { useEffect: (effect) => effect() },
      "@/hooks/useThemeVisibility": { useThemeVisibility: () => ({ restore: false, loaded: true }) },
      "@/hooks/useFlag": { useFlag: (key) => flags[key] === true, useFlagLoaded: () => true },
      "@/lib/flags/keys": { HTPR_7328_ROUNDED_THEME_FLAG: "htpr-7328-rounded-theme" },
      "@/lib/flags/definitions/htpr-8054-graphite-2": { HTPR_8054_GRAPHITE_2_FLAG: "htpr-8054-graphite-2" },
      "@/lib/flags/definitions/htpr-9000-square-corners": { HTPR_9000_SQUARE_CORNERS_FLAG: FLAG },
    });
    listener();
    return { classes, theme: attributes["data-theme"] };
  });
}

test("flag on marks Light, AMOLED and Graphite 2 for 4px corners, never the Rounded theme", () => {
  for (const [stored, theme] of [["porcelain", "porcelain"], ["amoled", "amoled"], ["graphite-2", "graphite-2"]]) {
    const on = rootClassesAfterListener({ stored, squareCorners: true });
    assert.equal(on.theme, theme);
    assert.ok(on.classes.has(SQUARE_CORNERS_CLASS), `${theme} should use 4px corners`);
    const off = rootClassesAfterListener({ stored, squareCorners: false });
    assert.equal(off.classes.has(SQUARE_CORNERS_CLASS), false, `${theme} keeps round corners with the flag off`);
  }
  for (const dark of [false, true]) {
    const rounded = rootClassesAfterListener({ stored: "rounded", squareCorners: true, graphite2: false, dark });
    assert.equal(rounded.theme, dark ? "rounded-dark" : "rounded-light");
    assert.equal(rounded.classes.has(SQUARE_CORNERS_CLASS), false);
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

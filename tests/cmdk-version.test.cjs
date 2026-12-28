const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const { loadModule } = require("./helpers/loadModule.cjs");
const React = require("react");
const { renderToStaticMarkup } = require("react-dom/server");
const { JSDOM } = require("jsdom");
const { getNextConfigEnv } = require("next/dist/lib/static-env");
const { spawnSync } = require("node:child_process");
const { createRequire } = require("node:module");

const root = path.resolve(__dirname, "..");
const paletteFile = "src/components/Modals/commands/HTC/commands.tsx";
const buildEnv = {
  NEXT_PUBLIC_BUILD_ID: "a91d4481234567890",
  NEXT_PUBLIC_BUILD_TIME: "2026-10-03T13:55:00.000Z",
};
const read = (file) => fs.readFileSync(path.join(root, file), "utf8");
const noop = () => {};
const defaultExport = (value) => ({ __esModule: true, default: value });

function renderPalette({ mobile = false, env = buildEnv, rows = 2 } = {}) {
  const atoms = {
    calendarSettingsAtom: { default: { showWeekends: true } },
    boardLayoutAtom: { default: "board" },
    showCommandsAtom: { default: { show: false, mode: 0 } },
  };
  const commands = [{ group: "Board", commandLists: Array.from({ length: rows }, (_, index) => ({
    key: index === 0 ? "createTask" : index === 1 ? "createBoard" : `command-${index}`,
    name: index === 0 ? "Create task" : index === 1 ? "Create board" : `Command ${index}`,
    commandMode: index + 1,
  })) }];
  const modal = ({ children, isOpen, className, contentClassName }) => isOpen
    ? React.createElement("div", { className: "modal show", style: { display: "block" } },
      React.createElement("div", { className: `modal-dialog ${className}` },
        React.createElement("div", { className: `modal-content ${contentClassName}` }, children)))
    : null;
  const mocks = {
    react: React,
    "react-dom": require("react-dom"),
    "react/jsx-runtime": require("react/jsx-runtime"),
    "next/navigation": { useRouter: () => ({ push() {} }), usePathname: () => "/project" },
    reactstrap: {
      Modal: modal,
      ModalBody: ({ children, className }) => React.createElement("div", { className: `modal-body ${className}` }, children),
    },
    "@/store": new Proxy(atoms, { get: (_, key) => atoms[key] ??= { default: key === "frequentlyUsedHTCAton" ? {} : null } }),
    "@/store/currentPageActions": { currentPageActionsAtom: { default: null } },
    "@/lib/state": {
      useRecoilState: (atom) => React.useState(atom.default),
      useRecoilValue: (atom) => atom.default,
      useSetRecoilState: () => noop,
    },
    "@/hooks/useFlag": { useFlagLoaded: () => true, useFlag: () => false },
    "@/lib/contexts/mobileContext": { MobileViewContext: React.createContext(mobile) },
    "@/lib/contexts/TourContext": { useTourContext: () => ({ endTour: noop }) },
    "@/hooks/MultiPages/useGetAllProjectsMinimal": { useGetAllProjectsMinimal: () => ({ data: [] }) },
    "@/hooks/RecoilRoot/useHypertasksRecoilStates": defaultExport(() => ({ resetShowCommands: noop })),
    "@/hooks/MultiPages/HTC/useHTC": defaultExport(() => ({ keyword: "", onKeyChange: noop, filterCommands: commands })),
    "@/utils/helperFunctions/Views/ViewsHelperFunctions": {
      getActiveEmptySectionSettingFromProject: () => "Shown", getActiveStalenessFromProject: () => false,
    },
    "./AllCommands": { getAllCommands: () => commands, getMobileCommandGroups: (groups) => groups, getBoardMenuCommands: (groups) => groups, withCardSettingsCommand: (groups) => groups },
    "./MobileCommandIcon": { MobileCommandIcon: () => null },
    "./ComposeTaskWriter": defaultExport(() => null),
    "@/utils/getCurrentUser": { getCurrentUserFromCookies: () => null },
    "@/lib/contexts/deviceContext": { useDeviceContext: () => false },
    nookies: {},
    "@/utils/undoActions/helperFuncs": { cn: (...values) => values.filter(Boolean).join(" ") },
    "@/hooks/MultiPages/useClickOutside": defaultExport(noop),
    "@/components/PageComponents/Interactive-Onboarding/Components/TutorialTip": defaultExport(() => null),
    "@/components/Modals/Sheets": {
      MobileBottomSheet: ({ children, bottomSlot }) => React.createElement("div", { "data-mobile-sheet": "" }, children, bottomSlot),
    },
  };
  const stubs = new Proxy(mocks, {
    has: (known, specifier) => {
      if (Object.hasOwn(known, specifier) || specifier.endsWith(".scss")) return true;
      assert.ok(specifier === "lucide-react" || /^(?:@\/|\.)/.test(specifier), `Unexpected import: ${specifier}`);
      return false;
    },
    get: (known, specifier) => specifier.endsWith(".scss") ? defaultExport({ links_modal: "links_modal" }) : known[specifier],
  });
  const { NEXT_PUBLIC_BUILD_ID, NEXT_PUBLIC_BUILD_TIME } = env;
  const palette = loadModule(paletteFile, stubs, { globals: {
    document: { activeElement: null },
    process: Object.create(process, { env: { value: { ...process.env, NEXT_PUBLIC_BUILD_ID, NEXT_PUBLIC_BUILD_TIME } } }),
  } });
  return renderToStaticMarkup(React.createElement(palette.default, { isOpen: true }));
}

function buildConfig(env = {}, gitSha = "a91d448", gitAvailable = true) {
  const configModule = { exports: {} };
  const configRequire = (specifier) => {
    if (["@next/bundle-analyzer", "next-pwa"].includes(specifier)) return () => (config) => config;
    if (specifier === "@posthog/nextjs-config") return { withPostHogConfig: (config) => config };
    if (specifier === "node:child_process") return { execFileSync: (_node, args, options) => {
      assert.deepEqual(args, ["scripts/generate-flag-index.mjs"]);
      assert.equal(options.cwd, root);
    } };
    if (specifier === "child_process") return { execSync: () => {
      if (!gitAvailable) throw new Error("No git checkout");
      return Buffer.from(gitSha);
    } };
    throw new Error(`Unexpected config import: ${specifier}`);
  };
  configRequire.resolve = createRequire(path.join(root, "next.config.js")).resolve;
  new Function("require", "module", "process", "__dirname", read("next.config.js"))(
    configRequire, configModule, { env, execPath: process.execPath }, root,
  );
  return configModule.exports;
}

function footer(html) {
  const dom = new JSDOM(html);
  try { return dom.window.document.querySelector("[data-cmdk-version]")?.textContent ?? null; }
  finally { dom.window.close(); }
}

if (require.main === module) {
  test("desktop palette renders no build version line", () => {
    assert.equal(footer(renderPalette()), null);
    assert.equal(footer(renderPalette({ mobile: true })), null);
  });

  test("Vercel and git/prebuilt build paths supply Next's static client environment", () => {
    const before = Date.now();
    const config = buildConfig({ VERCEL_GIT_COMMIT_SHA: buildEnv.NEXT_PUBLIC_BUILD_ID, BUILD_ID: "older-build" });
    assert.equal(config.env.NEXT_PUBLIC_BUILD_ID, buildEnv.NEXT_PUBLIC_BUILD_ID);
    assert.ok(Date.parse(config.env.NEXT_PUBLIC_BUILD_TIME) >= before);
    assert.ok(Date.parse(config.env.NEXT_PUBLIC_BUILD_TIME) <= Date.now());
    const inlined = getNextConfigEnv(config);
    assert.equal(inlined["process.env.NEXT_PUBLIC_BUILD_ID"], buildEnv.NEXT_PUBLIC_BUILD_ID);
    assert.equal(inlined["process.env.NEXT_PUBLIC_BUILD_TIME"], config.env.NEXT_PUBLIC_BUILD_TIME);
    assert.equal(buildConfig().env.NEXT_PUBLIC_BUILD_ID, "a91d448");
    assert.equal(buildConfig({ BUILD_ID: "prebuilt" }).env.NEXT_PUBLIC_BUILD_ID, "prebuilt");
    assert.equal(buildConfig({}, "", false).env.NEXT_PUBLIC_BUILD_ID, "dev");
    const deployedConfig = spawnSync(process.execPath, ["-e", 'console.log(JSON.stringify(require("./next.config.js").env))'], {
      cwd: root,
      encoding: "utf8",
      env: { PATH: process.env.PATH, NODE_ENV: "production", VERCEL_GIT_COMMIT_SHA: buildEnv.NEXT_PUBLIC_BUILD_ID },
    });
    assert.equal(deployedConfig.status, 0, deployedConfig.stderr);
    const actualEnv = JSON.parse(deployedConfig.stdout);
    assert.equal(actualEnv.NEXT_PUBLIC_BUILD_ID, buildEnv.NEXT_PUBLIC_BUILD_ID);
    assert.ok(Number.isFinite(Date.parse(actualEnv.NEXT_PUBLIC_BUILD_TIME)));
  });

  test("client uses static metadata, not the live version endpoint or current clock", () => {
    const source = read(paletteFile);
    assert.match(source, /process\.env\.NEXT_PUBLIC_BUILD_ID/);
    assert.doesNotMatch(source, /fetch\(|\/api\/version/);
    assert.doesNotMatch(source, /data-cmdk-version|ModalHintBar/);
    const before = renderPalette();
    const previous = process.env.NEXT_PUBLIC_BUILD_ID;
    try {
      process.env.NEXT_PUBLIC_BUILD_ID = "newdeploy";
      assert.equal(renderPalette(), before);
    } finally {
      if (previous === undefined) delete process.env.NEXT_PUBLIC_BUILD_ID;
      else process.env.NEXT_PUBLIC_BUILD_ID = previous;
    }
  });
}

module.exports = { renderPalette, paletteFile, buildEnv };

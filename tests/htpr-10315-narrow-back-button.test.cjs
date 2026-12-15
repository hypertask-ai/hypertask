const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const React = require("react");
const { renderToStaticMarkup } = require("react-dom/server");
const { JSDOM } = require("jsdom");
const { loadModule, root } = require("./helpers/loadModule.cjs");

const read = (file) => fs.readFileSync(path.join(root, file), "utf8");
const tokens = (element) => element.className.split(/\s+/).filter(Boolean);

function renderBackButton({ mbl, railOn }) {
  const BackButton = loadModule("src/components/Buttons/BackButton.tsx", {
    "next/navigation": { useRouter: () => ({ back: () => null }) },
    "lucide-react": { ArrowLeft: () => null },
    "../Common/Tooltip": { default: () => null },
    "@/assets/gobackicon.svg": { default: "/goback.svg" },
    "next/image": { default: (props) => React.createElement("img", { alt: props.alt }) },
    "@/lib/contexts/mobileContext": { MobileViewContext: React.createContext(mbl) },
    "@/utils/undoActions/helperFuncs": { cn: (...parts) => parts.filter(Boolean).join(" ") },
    "@/lib/state": { useRecoilValue: () => railOn },
    "@/store": { appShellRailAtom: Symbol("appShellRail") },
    "@/lib/constants/appShellRail": { APP_SHELL_RAIL_OFFSET: "calc(var(--app-shell-rail-w, 48px) + 8px)" },
  }).default;
  return renderToStaticMarkup(
    React.createElement(BackButton, { left: railOn ? 56 : undefined }),
  );
}

test("AllTasks and Starred keep their rail wrapper mounted across narrow widths", () => {
  for (const file of ["src/app/all-tasks/AllTasks.tsx", "src/app/starred/StarredComp.tsx"]) {
    const source = read(file);
    assert.doesNotMatch(source, /MobileViewContext/, file);
    assert.match(source, /const appShellRailOn = useRecoilValue\(appShellRailAtom\);/, file);
    assert.match(
      source,
      /\{appShellRailOn \? <div className="md:pl-\[var\(--app-shell-rail-w,48px\)\]">\{content\}<\/div> : content\}/,
      file,
    );
  }
});

test("the back button renders both controls and chooses them by md width classes, not device state", () => {
  const desktopContext = renderBackButton({ mbl: false, railOn: true });
  const phoneContext = renderBackButton({ mbl: true, railOn: true });
  assert.equal(desktopContext, phoneContext);

  const controls = [...new JSDOM(desktopContext).window.document.body.children];
  assert.equal(controls.length, 2);
  const [desktop, phone] = controls;
  for (const token of ["hidden", "md:flex"]) assert.ok(tokens(desktop).includes(token), token);
  assert.equal(tokens(desktop).includes("flex"), false);
  assert.equal(desktop.style.display, "");
  for (const token of ["flex", "md:hidden"]) assert.ok(tokens(phone).includes(token), token);
  assert.equal(tokens(phone).includes("hidden"), false);

  const source = read("src/components/Buttons/BackButton.tsx");
  assert.doesNotMatch(source, /MobileViewContext/);
  assert.doesNotMatch(source, /return !_mbl \?/);
});

test("Starred keeps its desktop and phone back controls on md width classes", () => {
  const source = read("src/app/starred/StarredComp.tsx");
  assert.match(source, /hidden md:flex/);
  assert.match(source, /flex md:hidden/);
  assert.doesNotMatch(source, /const isMbl/);
});

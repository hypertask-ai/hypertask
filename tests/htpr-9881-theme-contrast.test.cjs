const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const React = require("react");
const { renderToStaticMarkup } = require("react-dom/server");
const { loadModule } = require("./helpers/loadModule.cjs");

const root = path.resolve(__dirname, "..");
const themesPath = path.join(root, "src/styles/tailwindThemes");
const lightThemes = ["light.css", "porcelain.css", "dia.css"];

const themeCss = (file) => fs.readFileSync(path.join(themesPath, file), "utf8");

const classTokens = {
  "text-white-black": "--color-white-black",
  "text-text-light-gray": "--color-text-light-gray",
  "text-label-component": "--color-text-labelComponent",
};

const staticGreyTokens = ["text-header-text", "text-icon-dark-gray"];

const { inboxConfig } = loadModule("src/lib/configs/inbox.config.ts");

const cn = (...classes) => classes.filter(Boolean).join(" ");
const MobileViewContext = React.createContext(false);
const nudgeState = {
  bothOff: true,
  pushDenied: false,
  pending: null,
  enablePush() {},
  enableEmail() {},
};
const nudgeSnapshot = {
  scope: { accountId: 985 },
  data: { nudge: { visible: true, pushDenied: false } },
};

const InboxNotifyNudge = loadModule("src/components/notifications/InboxNotifyNudge.tsx", {
  "@/lib/contexts/mobileContext": { MobileViewContext },
  "@/lib/firstScreen/SurfaceContext": { useFirstScreenSurface: () => nudgeSnapshot },
  "@/lib/firstScreen/inboxDocument": { getInboxDocument: (snapshot) => snapshot },
  "@/hooks/General/useHydrated": { useHydrated: () => false },
  "@/hooks/notifications/useNotificationNudge": { useNotificationNudge: () => nudgeState },
  "@/lib/configs/general.config": { MOBILE_TARGET: "min-h-[44px] min-w-[44px]" },
  "@/utils/undoActions/helperFuncs": { cn },
  "lucide-react": { Bell: () => null, X: () => null },
}).default;

const surfaces = [
  ["phone", true],
  ["desktop", false],
];

const nudgeMarkup = (phone) =>
  renderToStaticMarkup(
    React.createElement(MobileViewContext.Provider, { value: phone }, React.createElement(InboxNotifyNudge)),
  );

const elements = (html, tag) =>
  [...html.matchAll(new RegExp(`<${tag}\\b[^>]*>[\\s\\S]*?</${tag}>`, "g"))].map((match) => match[0]);

const openingTag = (markup) => markup.slice(0, markup.indexOf(">") + 1);

const classList = (markup) => {
  const found = openingTag(markup).match(/class="([^"]*)"/);
  assert.ok(found, `a rendered inbox nudge element must carry a class attribute: ${markup}`);
  return found[1].split(/\s+/).filter(Boolean);
};

const classesIn = (html) =>
  [...html.matchAll(/class="([^"]*)"/g)].flatMap((match) => match[1].split(/\s+/).filter(Boolean));

const textClasses = (markup) =>
  classList(markup).filter((name) => name.startsWith("text-") && !name.startsWith("text-dense") && !name.startsWith("text-meta"));

const plainText = (markup) =>
  markup
    .replace(/<[^>]*>/g, "")
    .replace(/\s+/g, " ")
    .trim();

const literalColor = (value) => {
  const trimmed = value.trim().toLowerCase();
  if (trimmed === "white") return "#ffffff";
  if (trimmed === "black") return "#000000";
  const rgb = trimmed.match(/^rgba?\(\s*(\d+),\s*(\d+),\s*(\d+)/);
  if (rgb) {
    return `#${rgb.slice(1, 4).map((channel) => Number(channel).toString(16).padStart(2, "0")).join("")}`;
  }
  assert.ok(/^#[0-9a-f]{3,8}$/.test(trimmed), `unsupported color literal: ${value.trim()}`);
  return trimmed;
};

const cssValue = (css, name) => {
  const matches = [...css.matchAll(new RegExp(`${name}\\s*:\\s*([^;]+);`, "g"))];
  assert.ok(matches.length > 0, `${name} must be defined`);
  return matches[matches.length - 1][1];
};

const cssColor = (css, name) => literalColor(cssValue(css, name));

const hslColor = (triple) => {
  const [hue, saturation, lightness] = triple.trim().split(/\s+/).map(Number.parseFloat);
  const chroma = (1 - Math.abs((2 * lightness) / 100 - 1)) * (saturation / 100);
  const secondary = chroma * (1 - Math.abs(((hue / 60) % 2) - 1));
  const offset = lightness / 100 - chroma / 2;
  const [red, green, blue] =
    hue < 60 ? [chroma, secondary, 0]
      : hue < 120 ? [secondary, chroma, 0]
        : hue < 180 ? [0, chroma, secondary]
          : hue < 240 ? [0, secondary, chroma]
            : hue < 300 ? [secondary, 0, chroma]
              : [chroma, 0, secondary];
  return `#${[red, green, blue].map((channel) => Math.round((channel + offset) * 255).toString(16).padStart(2, "0")).join("")}`;
};

const luminance = (hex) => {
  const full = hex.length === 4 ? `#${hex.slice(1).split("").map((channel) => channel + channel).join("")}` : hex;
  const [red, green, blue] = [1, 3, 5].map((index) => {
    const channel = Number.parseInt(full.slice(index, index + 2), 16) / 255;
    return channel <= 0.03928 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * red + 0.7152 * green + 0.0722 * blue;
};

const contrast = (foreground, background) => {
  const [first, second] = [luminance(foreground), luminance(background)];
  return (Math.max(first, second) + 0.05) / (Math.min(first, second) + 0.05);
};

const assertReadable = (foreground, background, label) => {
  const ratio = contrast(foreground, background);
  assert.ok(ratio >= 4.5, `${label}: ${foreground} on ${background} is ${ratio.toFixed(2)}:1, below the 4.5:1 WCAG AA floor`);
};

const themeToken = (className, label) => {
  assert.ok(Object.hasOwn(classTokens, className), `${label} must be a theme-aware text token, got: ${className}`);
  return classTokens[className];
};

const firstMatch = (text, pattern, message) => {
  const found = text.match(pattern);
  assert.ok(found, message);
  return found;
};

test("graphite-2 primary buttons draw a light foreground on their dark surface", () => {
  const css = themeCss("graphite-2.css");
  for (const [surface, foreground] of [
    ["--shadcn-primary", "--primary-foreground"],
    ["--accent", "--accent-foreground"],
  ]) {
    assertReadable(hslColor(cssValue(css, foreground)), hslColor(cssValue(css, surface)), `graphite-2 ${foreground} on ${surface}`);
  }
});

test("graphite-2 ticket rail labels clear WCAG AA on the card surface", () => {
  const css = themeCss("graphite-2.css");
  const rule = firstMatch(css, /\[data-task-property-label\]\s*\{([^}]*)\}/, "graphite-2 must style the ticket rail label");
  const color = firstMatch(rule[1], /color:\s*var\((--[a-z0-9-]+)\)/i, "the ticket rail label must take its color from a theme token");
  assertReadable(cssColor(css, color[1]), cssColor(css, "--bg-cardBackground"), "graphite-2 ticket rail label");
});

test("light inbox ids and previews clear WCAG AA on the inbox surfaces", () => {
  const tokens = ["secondary", "darkGray"].map((key) =>
    themeToken(inboxConfig.colors.text[key], `inboxConfig.colors.text.${key}`),
  );
  for (const file of lightThemes) {
    const css = themeCss(file);
    for (const token of tokens) {
      for (const surface of ["--bg-containerBackground", "--bg-pageBackground"]) {
        assertReadable(cssColor(css, token), cssColor(css, surface), `${file} inbox ${token} on ${surface}`);
      }
    }
  }
});

test("the rendered inbox notification action clears WCAG AA on its banner surface", () => {
  for (const [surface, phone] of surfaces) {
    const action = elements(nudgeMarkup(phone), "button").find(
      (markup) => plainText(markup) === "Enable notifications",
    );
    assert.ok(action, `the ${surface} nudge renders the enable notifications action`);
    const tokens = textClasses(action);
    assert.equal(tokens.length, 1, `the ${surface} action must take its colour from one theme token, got: ${tokens.join(" ") || "none"}`);
    const token = themeToken(tokens[0], `the ${surface} inbox notification action`);
    for (const file of lightThemes) {
      const css = themeCss(file);
      assertReadable(cssColor(css, token), cssColor(css, "--bg-hover-active"), `${file} ${surface} inbox action ${token} on --bg-hover-active`);
    }
  }
});

test("inbox quiet text stays on theme tokens", () => {
  for (const [surface, phone] of surfaces) {
    const classes = classesIn(nudgeMarkup(phone));
    const hardcoded = classes.filter((name) => name.startsWith("text-[#"));
    assert.deepEqual(hardcoded, [], `the ${surface} inbox nudge must not hardcode a text colour`);
    const staticGrey = classes.filter((name) => staticGreyTokens.includes(name));
    assert.deepEqual(staticGrey, [], `the ${surface} inbox nudge must not use a static grey text token`);
  }
  for (const key of ["primary", "secondary", "darkGray"]) {
    themeToken(inboxConfig.colors.text[key], `inboxConfig.colors.text.${key}`);
  }
});

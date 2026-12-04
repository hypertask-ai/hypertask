const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const root = path.resolve(__dirname, "..");
const themesPath = path.join(root, "src/styles/tailwindThemes");
const inboxConfigPath = path.join(root, "src/lib/configs/inbox.config.ts");
const nudgePath = path.join(root, "src/components/notifications/InboxNotifyNudge.tsx");
const lightThemes = ["light.css", "porcelain.css", "dia.css"];
const quietSurfaces = [
  "src/app/inbox/Inbox.tsx",
  "src/lib/configs/inbox.config.ts",
  "src/components/notifications/InboxNotifyNudge.tsx",
];

const themeCss = (file) => fs.readFileSync(path.join(themesPath, file), "utf8");
const source = (file) => fs.readFileSync(path.join(root, file), "utf8");

const classTokens = {
  "text-white-black": "--color-white-black",
  "text-text-light-gray": "--color-text-light-gray",
  "text-label-component": "--color-text-labelComponent",
};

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

const themeToken = (className) => {
  const token = classTokens[className];
  assert.ok(token, `${className} must be a theme-aware text token`);
  return token;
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
  const config = source(inboxConfigPath);
  const tokens = ["secondary", "darkGray"].map((key) => {
    const match = firstMatch(config, new RegExp(`${key}:\\s*"([^"]+)"`), `inboxConfig.colors.text.${key} must be defined`);
    return themeToken(match[1]);
  });
  for (const file of lightThemes) {
    const css = themeCss(file);
    for (const token of tokens) {
      for (const surface of ["--bg-containerBackground", "--bg-pageBackground"]) {
        assertReadable(cssColor(css, token), cssColor(css, surface), `${file} inbox ${token} on ${surface}`);
      }
    }
  }
});

test("light inbox notification action clears WCAG AA on its banner surface", () => {
  const nudge = source(nudgePath);
  const actions = [...nudge.matchAll(/<button[\s\S]*?<\/button>/g)]
    .map((match) => match[0])
    .filter((button) => button.includes("Enable notifications"));
  assert.equal(actions.length, 2, "InboxNotifyNudge renders the action for phone and desktop");
  const tokens = actions.map((button) => {
    const match = firstMatch(button, /text-(?:white-black|text-light-gray|label-component)/, "the action must take its color from a theme token");
    return themeToken(match[0]);
  });
  for (const file of lightThemes) {
    const css = themeCss(file);
    for (const token of tokens) {
      assertReadable(cssColor(css, token), cssColor(css, "--bg-hover-active"), `${file} inbox action ${token} on --bg-hover-active`);
    }
  }
});

test("inbox quiet text stays on theme tokens", () => {
  for (const file of quietSurfaces) {
    const text = source(file);
    assert.ok(!/text-\[#[0-9a-f]{3,8}\]/i.test(text), `${file} must not hardcode a text color`);
    assert.ok(!/text-(?:header-text|icon-dark-gray)/.test(text), `${file} must not use a static grey text token`);
  }
});

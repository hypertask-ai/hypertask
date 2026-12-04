const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const React = require("react");
const { renderToStaticMarkup } = require("react-dom/server");
const { loadModule } = require("./helpers/loadModule.cjs");

const root = path.resolve(__dirname, "..");
const cn = (...classes) => classes.filter(Boolean).join(" ");

const components = loadModule("src/app/login/EmailAuth/EmailAuthComponents.tsx", {
  "@/utils/undoActions/helperFuncs": { cn },
  "@/lib/configs/auth.config": { default: { emailLink: { troubleshootingUrl: "https://help.hypertask.ai/help" } } },
  "./useEmailAuth": {},
  "lucide-react": { CircleQuestionMark: () => null },
});

const { boatEmailAuthStyleConfig, emailAuthStyleConfig } = loadModule("src/app/login/LoginMiddle.tsx", {
  "@/utils/undoActions/helperFuncs": { cn },
  "@/lib/configs/auth.config": { default: {} },
  "@/lib/auth/betterAuthClient": { authClient: {} },
  "@/lib/auth/safeReturnTo": {},
  "./EmailAuth": { default: () => null },
  "./LoginButton": { default: () => null },
  "next/link": { default: () => null },
  "next/navigation": {},
});

const state = {
  step: "form",
  email: "person@example.com",
  verificationCode: "123456",
  isLoading: false,
  errors: { email: "Enter a valid email", code: "Wrong code", general: "Something went wrong" },
};
const handlers = new Proxy({}, { get: () => () => {} });

const renderAll = (styleConfig) =>
  ["EmailForm", "LinkSent", "CodeInput", "SigningIn"].map((name) => ({
    name,
    html: renderToStaticMarkup(React.createElement(components[name], { state, handlers, styleConfig })),
  }));

const classTokens = (html) =>
  [...html.matchAll(/class="([^"]*)"/g)].flatMap((match) => match[1].split(/\s+/).filter(Boolean));

const bootstrapCollisions = ["text-white", "bg-white", "text-black", "bg-transparent", "bg-gray-800", "hover:text-white", "border"];

for (const [label, styleConfig] of [["Day theme login", boatEmailAuthStyleConfig], ["unstyled email login", undefined]]) {
  test(`${label} renders no Bootstrap-colliding color classes on any step`, () => {
    for (const { name, html } of renderAll(styleConfig)) {
      const tokens = classTokens(html);
      assert.ok(tokens.includes("text-white-black"), `${name} uses the theme text token`);
      for (const collision of bootstrapCollisions) {
        assert.ok(!tokens.includes(collision), `${name} must not render ${collision}`);
      }
      assert.deepEqual(tokens.filter((token) => token.startsWith("!")), [], `${name} must not rely on ! overrides`);
    }
  });
}

test("Day theme email and code inputs use readable theme colors", () => {
  const html = renderAll(boatEmailAuthStyleConfig).map((entry) => entry.html).join("");
  assert.match(html, /<strong class="font-semibold text-white-black">person@example\.com<\/strong>/);
  assert.match(html, /<svg class="h-6 w-6 text-white-black"[^>]*aria-hidden="true"/);
  assert.match(html, /<input id="verification-code"[^>]*class="[^"]*bg-active-list-element[^"]*text-white-black/);
  assert.match(html, /class="[^"]*bg-shadcn-primary[^"]*text-primary-foreground[^"]*"/);
});

test("dark login keeps its own input and button colors instead of losing them to defaults", () => {
  const html = renderAll(emailAuthStyleConfig).map((entry) => entry.html).join("");
  const tokens = classTokens(html);
  assert.ok(tokens.includes("bg-[#212429]"));
  assert.ok(tokens.includes("bg-[#333B47]"));
  assert.ok(!tokens.includes("bg-transparent"));
  assert.ok(!tokens.includes("bg-white"));
  assert.deepEqual(tokens.filter((token) => token.startsWith("!")), []);
});

test("code input works with one-time-code autofill, numeric keypad and screen readers", () => {
  const html = renderToStaticMarkup(React.createElement(components.CodeInput, { state, handlers, styleConfig: boatEmailAuthStyleConfig }));
  const input = html.match(/<input id="verification-code"[^>]*>/)?.[0];
  assert.ok(input, "code input has a stable id");
  assert.match(input, /inputMode="numeric"/i);
  assert.match(input, /autoComplete="one-time-code"/i);
  assert.match(input, /aria-label="Verification code"/);
  assert.match(input, /\btext-base\b/);
});

test("email input opens the email keyboard without iOS zoom", () => {
  const html = renderToStaticMarkup(React.createElement(components.EmailForm, { state, handlers, styleConfig: boatEmailAuthStyleConfig }));
  const input = html.match(/<input id="email"[^>]*>/)?.[0];
  assert.match(input, /inputMode="email"/i);
  assert.match(input, /aria-label="Email address"/);
  assert.match(input, /\btext-base\b/);
});

test("login top section grows with its content instead of clipping it on short phones", () => {
  const source = fs.readFileSync(path.join(root, "src/app/login/LoginComponent.tsx"), "utf8");
  const className = source.match(/id="login-top"\s+className="([^"]*)"/)?.[1];
  assert.ok(className, "login-top keeps a static class list");
  const tokens = className.split(/\s+/);
  assert.ok(tokens.includes("min-h-[100svh]"));
  assert.ok(!tokens.includes("h-[100svh]"));
  assert.ok(!tokens.includes("overflow-hidden"));
});

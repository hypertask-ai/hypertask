const test = require("node:test");
const assert = require("node:assert/strict");
const React = require("react");
const { renderToStaticMarkup } = require("react-dom/server");
const { JSDOM } = require("jsdom");
const { loadModule } = require("./helpers/loadModule.cjs");

const mocks = {
  "@/utils/undoActions/helperFuncs": { cn: (...parts) => parts.filter(Boolean).join(" ") },
  "next/link": { default: ({ children, ...props }) => React.createElement("a", props, children) },
  "next/navigation": {
    useSearchParams: () => new URLSearchParams(""),
    useRouter: () => ({ push() {} }),
  },
  "./EmailAuth": { default: () => React.createElement("div", null, "Continue with email") },
  "./LoginButton": {
    default: ({ label }) => React.createElement("button", { type: "button" }, label),
  },
  "@/lib/configs/auth.config": {
    default: { redirect: { afterLogin: "/my-tasks" } },
  },
  "@/lib/auth/betterAuthClient": {
    authClient: { signIn: { passkey: async () => ({}) } },
  },
  "@/lib/auth/safeReturnTo": {
    parseSafeReturnTo: () => null,
    POST_LOGIN_REDIRECT_STORAGE_KEY: "returnTo",
  },
};

function loadLoginMiddle() {
  return loadModule("src/app/login/LoginMiddle.tsx", mocks).LoginMiddle;
}

for (const boatDevModel of [false, true]) {
  test(`server render keeps the passkey button visible with boatDevModel=${boatDevModel}`, () => {
    const LoginMiddle = loadLoginMiddle();
    const html = renderToStaticMarkup(
      React.createElement(LoginMiddle, { serifClassName: "serif", boatDevModel }),
    );
    assert.match(html, /Sign in with a passkey/);
  });
}

test("passkey button hides after mount when the browser has no WebAuthn", async () => {
  const dom = new JSDOM('<!doctype html><div id="root"></div>', {
    url: "https://example.test/login",
  });
  delete dom.window.PublicKeyCredential;
  const globals = {
    window: dom.window,
    document: dom.window.document,
    navigator: dom.window.navigator,
    sessionStorage: dom.window.sessionStorage,
    IS_REACT_ACT_ENVIRONMENT: true,
  };
  const previous = new Map(
    Object.keys(globals).map((key) => [
      key,
      Object.getOwnPropertyDescriptor(globalThis, key),
    ]),
  );
  let root;
  try {
    for (const [key, value] of Object.entries(globals)) {
      Object.defineProperty(globalThis, key, {
        configurable: true,
        writable: true,
        value,
      });
    }
    const LoginMiddle = loadLoginMiddle();
    root = require("react-dom/client").createRoot(
      dom.window.document.getElementById("root"),
    );
    await React.act(async () => {
      root.render(
        React.createElement(LoginMiddle, {
          serifClassName: "serif",
          boatDevModel: false,
        }),
      );
    });
    const container = dom.window.document.getElementById("root");
    assert.doesNotMatch(container.textContent, /Sign in with a passkey/);
  } finally {
    if (root) await React.act(async () => root.unmount());
    dom.window.close();
    for (const [key, descriptor] of previous) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else delete globalThis[key];
    }
  }
});

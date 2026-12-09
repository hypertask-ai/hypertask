const assert = require("node:assert/strict");
const test = require("node:test");
const React = require("react");
const { JSDOM } = require("jsdom");
const { loadModule } = require("./helpers/loadModule.cjs");

const classesOf = (element) => (element.getAttribute("class") ?? "").split(/\s+/);

function useDom(t) {
  const dom = new JSDOM('<button id="opener">Create free account</button><div id="root"></div>');
  const names = ["window", "document", "IS_REACT_ACT_ENVIRONMENT", "fetch"];
  const previous = names.map((name) => [name, Object.getOwnPropertyDescriptor(global, name)]);
  global.window = dom.window;
  global.document = dom.window.document;
  global.IS_REACT_ACT_ENVIRONMENT = true;
  global.fetch = async () => ({ ok: true, json: async () => ({ success: true }) });
  t.after(() => {
    for (const [name, descriptor] of previous) {
      if (descriptor) Object.defineProperty(global, name, descriptor);
      else delete global[name];
    }
  });
  return dom;
}

async function renderModal(t) {
  const dom = useDom(t);
  const { createRoot } = require("react-dom/client");
  const { default: GuestLoginModal } = loadModule("src/components/Modals/GuestLoginModal/index.tsx", {
    "@/hooks/General/useAuth": { useAuth: () => ({ loginWithGoogle: async () => {} }) },
    "@/lib/auth/betterAuthClient": { authClient: { signIn: { passkey: async () => ({}) } } },
    "@/hooks/useFlag": { useFlag: () => false },
    "@/lib/flags/definitions/htpr-7983-free-mode-signup": { HTPR_7983_FREE_MODE_SIGNUP_FLAG: "htpr-7983" },
    "@/lib/demo/guestSignupLanding": { guestSignupLandingUrl: (url) => url },
    "lucide-react": { X: () => null, KeyRound: () => null },
  });
  const document = dom.window.document;
  const opener = document.getElementById("opener");
  opener.focus();
  function Host() {
    const [open, setOpen] = React.useState(true);
    return open ? React.createElement(GuestLoginModal, { onClose: () => setOpen(false) }) : null;
  }
  const root = createRoot(document.getElementById("root"));
  await React.act(async () => {
    root.render(React.createElement(Host));
  });
  return { dom, document, opener };
}

async function press(dom, key, shiftKey = false) {
  const event = new dom.window.KeyboardEvent("keydown", { key, shiftKey, bubbles: true, cancelable: true });
  await React.act(async () => {
    dom.window.document.activeElement.dispatchEvent(event);
  });
  return event;
}

async function submit(dom, form) {
  await React.act(async () => {
    form.dispatchEvent(new dom.window.Event("submit", { bubbles: true, cancelable: true }));
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

test("guest sign-up modal is a labelled modal dialog with a 44px close target", async (t) => {
  const { document } = await renderModal(t);
  const dialog = document.querySelector('[role="dialog"]');
  assert.ok(dialog, "no dialog role");
  assert.equal(dialog.getAttribute("aria-modal"), "true");
  assert.equal(document.getElementById(dialog.getAttribute("aria-labelledby"))?.textContent, "Log in or sign up");

  const close = dialog.querySelector('button[aria-label="Close"]');
  assert.ok(classesOf(close).includes("h-11") && classesOf(close).includes("w-11"), classesOf(close).join(" "));

  const email = dialog.querySelector('input[type="email"]');
  const label = document.querySelector(`label[for="${email.id}"]`);
  assert.equal(label?.textContent, "Email address");
  assert.ok(classesOf(email).includes("text-base"), classesOf(email).join(" "));
});

test("Tab and Shift+Tab stay inside the dialog and Escape returns focus to the opener", async (t) => {
  const { dom, document, opener } = await renderModal(t);
  const dialog = document.querySelector('[role="dialog"]');
  const focusable = [...dialog.querySelectorAll("button, input")];
  const first = focusable[0];
  const last = focusable[focusable.length - 1];

  last.focus();
  const forward = await press(dom, "Tab");
  assert.equal(forward.defaultPrevented, true);
  assert.equal(document.activeElement, first);

  const backward = await press(dom, "Tab", true);
  assert.equal(backward.defaultPrevented, true);
  assert.equal(document.activeElement, last);

  await press(dom, "Escape");
  assert.equal(document.querySelector('[role="dialog"]'), null);
  assert.equal(document.activeElement, opener);
});

test("errors use the destructive token and the code step autofills one-time codes with 4px controls", async (t) => {
  const { dom, document } = await renderModal(t);
  const form = document.querySelector("form");
  await submit(dom, form);
  const alert = document.querySelector('[role="alert"]');
  assert.ok(classesOf(alert).includes("text-destructive"), classesOf(alert).join(" "));

  const email = form.querySelector('input[type="email"]');
  const setValue = Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, "value").set;
  await React.act(async () => {
    setValue.call(email, "guest@example.com");
    email.dispatchEvent(new dom.window.Event("input", { bubbles: true }));
  });
  await submit(dom, form);

  const code = document.querySelector('input[inputmode="numeric"]');
  assert.ok(code, "code step did not render");
  assert.equal(code.getAttribute("autocomplete"), "one-time-code");
  assert.ok(classesOf(code).includes("text-base"), classesOf(code).join(" "));
  assert.equal(document.querySelector(`label[for="${code.id}"]`)?.textContent, "Verification code");

  const dialog = document.querySelector('[role="dialog"]');
  const legacy = [...dialog.querySelectorAll("*"), dialog].filter((element) =>
    classesOf(element).some((name) => ["btn", "btn-primary", "rounded-[5px]", "rounded-[8px]", "text-red-400"].includes(name)),
  );
  assert.deepEqual(legacy.map((element) => element.getAttribute("class")), []);
});

const test = require("node:test");
const assert = require("node:assert/strict");
const jwt = require("jsonwebtoken");
const { NextRequest } = require("next/server");
const { loadModule: load } = require("./helpers/loadModule.cjs");
const { emailStraightBoardStubs } = require("./helpers/stub-map.cjs");
const { stubFlags } = require("./helpers/flags.cjs");

const testSecret = "htpr-9069-unit-test-signing-key";
process.env.JWT_SECRET = testSecret;
process.env.RESEND_API_KEY = "unit-test-no-network";

function harness(t, { existingUser = null } = {}) {
  t.mock.method(console, "log", () => {});
  const sent = [];
  const records = new Map();
  const prisma = {
    user: { findFirst: async () => existingUser, findUnique: async () => existingUser },
    verificationCode: {
      upsert: async ({ where, create, update }) => {
        const record = records.get(where.email);
        records.set(where.email, record ? { ...record, ...update } : create);
      },
    },
  };
  const { POST } = load("src/app/api/auth/send-email-link/route.ts", {
    ...emailStraightBoardStubs,
    "@/lib/prisma": { default: prisma },
    "@/lib/flags": stubFlags({ "htpr-7553-email-straight-board": false }),
    "@/lib/flags/keys": { HTPR_7553_EMAIL_STRAIGHT_BOARD_FLAG: "htpr-7553-email-straight-board" },
    "@/lib/telemetry/signupAnalytics": { signupAttributionFromHeaders: () => ({}) },
    "@/lib/auth/getSessionUser": { getSessionUser: async () => null },
    "@/lib/services/verificationCodeService": load("src/lib/services/verificationCodeService.ts", {
      "@/lib/prisma": { default: prisma },
    }),
    "@/lib/auth/safeReturnTo": load("src/lib/auth/safeReturnTo.ts"),
    "@/lib/auth/requestBaseUrl": load("src/lib/auth/requestBaseUrl.ts"),
    "@/lib/auth/signupAttributionContext": { createSignupContext: async () => null, bindSignupCodeContext: async () => {} },
    "@/lib/email/sendEmail": { sendEmail: async (email) => sent.push(email) },
  });
  return {
    sent,
    records,
    send: () =>
      POST(
        new NextRequest("https://app.hypertask.ai/api/auth/send-email-link", {
          method: "POST",
          headers: { "Content-Type": "application/json", "x-forwarded-host": "app.hypertask.ai" },
          body: JSON.stringify({ email: "style-qa@yopmail.com" }),
        }),
      ),
  };
}

function visibleText(html) {
  return html.replace(/<[^>]*>/g, " ").replace(/&[a-z#0-9]+;/gi, " ");
}

test("sign-in email uses the shared grey layout with no emoji, no blue and no raw long link", async (t) => {
  const h = harness(t, { existingUser: { id: 6 } });
  assert.equal((await h.send()).status, 200);
  const email = h.sent.at(-1);
  const html = email.html;
  const code = h.records.get("style-qa@yopmail.com").code;

  assert.equal(email.subject, "Sign in to Hypertask");
  assert.match(html, /class="email-card"/);
  assert.match(html, />Hypertask</);
  assert.match(html, /class="cta"[^>]*background-color:#5C6070[^>]*>Sign in<\/a>/);
  assert.match(html, /class="secondary-cta"[^>]*>Copy link<\/a>/);
  assert.ok(html.includes(code));
  assert.match(html, /This link expires in 15 minutes\./);
  assert.match(html, /This code expires in 30 minutes\./);
  assert.match(html, /You got this email because someone asked to sign in with this address\./);

  for (const offStyle of ["#2563eb", "#4455BB", "#111827", "border-radius:8px", "border-radius:999px", "border-radius:12px", "🎯", "🔐"]) {
    assert.equal(html.includes(offStyle), false, `sign-in email still carries ${offStyle}`);
  }
  assert.doesNotMatch(html, /[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/u);
  assert.equal(visibleText(html).includes("https://"), false, "the long link is hidden behind the Copy link text");

  const link = new URL(html.match(/<a class="cta" href="([^"]+)"/)[1].replace(/&amp;/g, "&"));
  const payload = jwt.verify(link.searchParams.get("token"), testSecret);
  assert.equal(payload.sub, "style-qa@yopmail.com");
});

test("a first-time address gets the same grey layout with first-time copy", async (t) => {
  const h = harness(t);
  assert.equal((await h.send()).status, 200);
  const { subject, html } = h.sent.at(-1);
  assert.equal(subject, "Confirm your email to open your Hypertask board");
  assert.match(html, /class="email-card"/);
  assert.match(html, /class="cta"[^>]*>Sign in<\/a>/);
  assert.doesNotMatch(html, /#2563eb/);
  assert.doesNotMatch(html, /Quick Sign-in Link/);
});

const assert = require("node:assert/strict");
const test = require("node:test");
const { loadModule } = require("./helpers/loadModule.cjs");
const { stubFlags } = require("./helpers/flags.cjs");

const sql = (strings, ...values) => {
  const merged = { text: strings[0], values: [] };
  values.forEach((value, index) => {
    if (value && typeof value === "object" && "text" in value) {
      merged.text += value.text;
      merged.values.push(...value.values);
    } else {
      merged.text += "?";
      merged.values.push(value);
    }
    merged.text += strings[index + 1];
  });
  return merged;
};
const join = (parts, separator) => ({
  text: parts.map((part) => part.text).join(separator),
  values: parts.flatMap((part) => part.values),
});

function preferencesApi({ raw = true } = {}) {
  const calls = [];
  const record = (name, result) => async (args) => {
    calls.push({ name, args });
    return result;
  };
  const prisma = {
    userSetting: { update: record("update", {}), updateMany: record("updateMany", { count: 1 }) },
    ...(raw ? { $executeRaw: record("executeRaw", 1) } : {}),
  };
  const route = loadModule("src/app/api/users/preferences/route.ts", {
    "@/lib/ai/htpr7038ModelReset": { ensureHtpr7038ModelReset: async () => "disabled" },
    "@/lib/auth/currentUser": { loadCurrentUser: async () => ({ userId: 7 }) },
    "@/lib/flags": stubFlags({ "htpr-9004-thinking-effort": false }),
    "@/lib/mcp/readJsonBody": { readJsonBody: async (request) => ({ ok: true, body: await request.json() }) },
    "next/server": { NextResponse: { json: (body, options) => ({ body, status: options?.status ?? 200 }) } },
    "next/headers": {},
    "@/lib/prisma": { default: prisma },
    "@prisma/client": { Prisma: { sql, join } },
    "@/utils/controllers/users/fetch_preferences": { invalidateUserPreferenceCache: record("invalidate") },
    "@/lib/aiModelPreferences": {},
    "@/lib/aiModelOptions": {},
    "@/utils/helperFunctions/sanitizeRichHtml": {},
    "@/lib/dictationProvider": {},
    "@/models/Calendar/model": {},
  });
  return { calls, post: (body) => route.POST({ json: async () => body }) };
}

const names = (api) => api.calls.map((call) => call.name);

test("several unset-only preferences are filled by one statement before the settings read back", async () => {
  const api = preferencesApi();
  const response = await api.post({
    boardSortModeIfUnset: "lastUsed",
    aiChatOpenIfUnset: { aiChatOpenNewTickets: true, aiChatOpenTickets: false, aiChatOpenBoards: false },
  });
  assert.equal(response.status, 200);
  assert.deepEqual(names(api), ["executeRaw", "update", "invalidate"]);
  const [{ args: statement }] = api.calls;
  assert.equal(
    statement.text,
    'UPDATE "UserSetting" SET "boardSortMode" = COALESCE("boardSortMode", ?::text), ' +
      '"aiChatOpenNewTickets" = COALESCE("aiChatOpenNewTickets", ?::boolean), ' +
      '"aiChatOpenTickets" = COALESCE("aiChatOpenTickets", ?::boolean), ' +
      '"aiChatOpenBoards" = COALESCE("aiChatOpenBoards", ?::boolean) WHERE "userId" = ?',
  );
  assert.deepEqual(statement.values, ["lastUsed", true, false, false, 7]);
});

test("a single unset-only preference keeps the conditional update", async () => {
  const api = preferencesApi();
  const response = await api.post({ boardSortModeIfUnset: "lastUsed" });
  assert.equal(response.status, 200);
  assert.deepEqual(names(api), ["updateMany", "update", "invalidate"]);
  assert.deepEqual(api.calls[0].args, {
    where: { userId: 7, boardSortMode: null },
    data: { boardSortMode: "lastUsed" },
  });
});

test("without raw statement support every unset-only preference keeps its conditional update", async () => {
  const api = preferencesApi({ raw: false });
  const aiChatOpenIfUnset = { aiChatOpenNewTickets: true, aiChatOpenTickets: false, aiChatOpenBoards: false };
  const response = await api.post({ boardSortModeIfUnset: "teams", aiChatOpenIfUnset });
  assert.equal(response.status, 200);
  assert.deepEqual(names(api), ["updateMany", "updateMany", "updateMany", "updateMany", "update", "invalidate"]);
  assert.deepEqual(api.calls.slice(0, 4).map((call) => call.args), [
    { where: { userId: 7, boardSortMode: null }, data: { boardSortMode: "teams" } },
    ...Object.entries(aiChatOpenIfUnset).map(([key, value]) => ({
      where: { userId: 7, [key]: null },
      data: { [key]: value },
    })),
  ]);
});

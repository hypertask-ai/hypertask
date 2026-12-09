const assert = require("node:assert/strict");
const test = require("node:test");
const { loadModule } = require("./helpers/loadModule.cjs");
const {
  QUERY_CACHE_RECORD_SCHEMA_VERSION,
  accountCacheKey,
  shouldReplaceQueryCacheRecord,
} = loadModule("src/utils/queryCacheRecord.ts");

const record = (updatedAt, revision) => {
  const payload = new Blob(["{}"], { type: "application/json" });
  return {
    key: accountCacheKey(6),
    schemaVersion: QUERY_CACHE_RECORD_SCHEMA_VERSION,
    accountId: 6,
    revision,
    updatedAt,
    bytes: payload.size,
    payload,
  };
};

test("cache records order by timestamp, then revision, replacing invalid records", () => {
  const existing = record(100, "b");
  assert.equal(existing.key, "account:6");
  assert.equal(shouldReplaceQueryCacheRecord(existing, record(101, "a")), true);
  assert.equal(shouldReplaceQueryCacheRecord(existing, record(99, "z")), false);
  assert.equal(shouldReplaceQueryCacheRecord(existing, record(100, "c")), true);
  assert.equal(shouldReplaceQueryCacheRecord(existing, record(100, "a")), false);
  assert.equal(shouldReplaceQueryCacheRecord(existing, existing), false);
  for (const invalid of [
    null,
    [],
    { ...existing, bytes: 0 },
    { ...existing, accountId: 7 },
    { ...existing, schemaVersion: 0 },
  ]) {
    assert.equal(shouldReplaceQueryCacheRecord(invalid, record(99, "a")), true);
  }
});

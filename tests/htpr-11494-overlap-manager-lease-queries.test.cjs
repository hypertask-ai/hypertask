const assert = require("node:assert/strict");
const test = require("node:test");
const { setImmediate: nextTurn } = require("node:timers/promises");
const { loadModule } = require("./helpers/loadModule.cjs");

const { applyManagerLeaseAction } = loadModule("src/lib/flags/managerLease.ts", {
  "@/lib/flags": { FeatureFlagApprovalError: class extends Error {} },
});
const now = new Date("2026-12-31T08:00:00.000Z");
const later = new Date(now.getTime() + 30 * 60_000);
const current = {
  agentId: "manager-1", session: "lead", tokenHash: "a".repeat(64), ttlMinutes: 30,
  expiresAt: new Date(now.getTime() + 60_000), releasedAt: null, replacedAt: null, endedReason: null,
};
const receipt = { agentId: "manager-1", operationId: "op-0000000000000001", grantHash: current.tokenHash };

function leaseHarness(action, reads = {}) {
  const started = [];
  const writes = {};
  const grant = Promise.withResolvers();
  const operation = Promise.withResolvers();
  const begin = (name, result) => (query) => {
    started.push(name);
    writes[name] = query?.data;
    return result;
  };
  const tx = {
    $executeRaw: async () => 0,
    $queryRaw: async () => [{ id: 1 }],
    managerLeaseGrant: {
      findUnique: () => { started.push("same"); return reads.same ? reads.same() : Promise.resolve(current); },
      findFirst: () => { started.push("holder"); return reads.holder(); },
      updateMany: async () => { started.push("replace"); },
      create: begin("grant", grant.promise),
      update: begin("grant", grant.promise),
    },
    managerLeaseOperation: { findUnique: async () => null, create: begin("receipt", operation.promise) },
  };
  const run = (overrides = {}) => applyManagerLeaseAction(tx, {
    agentId: "manager-1", action, operationId: receipt.operationId, session: "lead", grantHash: current.tokenHash, ttlMinutes: 30, now, ...overrides,
  });
  return { started, writes, grant, operation, run };
}

async function assertGrantFailureWins({ grant, operation, run }) {
  let settled = false;
  const pending = run().finally(() => { settled = true; });
  const refused = assert.rejects(pending, /grant failed/);
  await nextTurn();
  operation.reject(new Error("receipt failed"));
  await nextTurn();
  assert.equal(settled, false);
  grant.reject(new Error("grant failed"));
  await refused;
}

async function assertReceiptFailureSurfaces({ grant, operation, run }) {
  const refused = assert.rejects(run(), /receipt failed/);
  await nextTurn();
  grant.resolve({});
  operation.reject(new Error("receipt failed"));
  await refused;
}

test("take overlaps both lookups, then the grant and receipt writes", async () => {
  const same = Promise.withResolvers();
  const holder = Promise.withResolvers();
  const lease = leaseHarness("take", { same: () => same.promise, holder: () => holder.promise });
  const pending = lease.run();
  await nextTurn();
  assert.deepEqual(lease.started, ["same", "holder"]);
  same.resolve(null);
  holder.resolve(null);
  await nextTurn();
  assert.deepEqual(lease.started, ["same", "holder", "replace", "grant", "receipt"]);
  assert.deepEqual(lease.writes.receipt, { ...receipt, action: "take", expiresAt: later });
  lease.grant.resolve({});
  lease.operation.resolve({});
  assert.deepEqual(await pending, { expiresAt: later });
  const empty = { same: async () => null, holder: async () => null };
  await assertGrantFailureWins(leaseHarness("take", empty));
  await assertReceiptFailureSurfaces(leaseHarness("take", empty));
});

test("take settles the same token before any holder failure or conflict", async () => {
  const failed = async () => { throw new Error("holder failed"); };
  const held = async () => ({ session: "other" });
  for (const holder of [failed, held]) {
    const lease = leaseHarness("take", { holder });
    assert.deepEqual(await lease.run({ operationId: undefined }), { expiresAt: current.expiresAt });
    await assert.rejects(lease.run({ ttlMinutes: 45 }), { status: 409, message: "take does not match the current lease" });
    await assert.rejects(lease.run({ agentId: "manager-2" }), { status: 403 });
    await assert.rejects(leaseHarness("take", { holder, same: async () => { throw new Error("same failed"); } }).run(), /same failed/);
  }
  const blocked = leaseHarness("take", { same: async () => null, holder: held });
  await assert.rejects(blocked.run(), { status: 409, message: "manager lease held by other" });
  assert.deepEqual(blocked.started, ["same", "holder"]);
  await assert.rejects(leaseHarness("take", { same: async () => null, holder: failed }).run(), /holder failed/);
});

for (const [action, expiresAt] of [["renew", later], ["release", null], ["handoff", null]]) {
  test(`${action} overlaps the grant and receipt writes and reports the grant failure first`, async () => {
    const lease = leaseHarness(action);
    const pending = lease.run();
    await nextTurn();
    assert.deepEqual(lease.started, ["same", "grant", "receipt"]);
    assert.deepEqual(lease.writes.grant, action === "renew" ? { expiresAt, renewedAt: now } : { releasedAt: now, endedReason: action });
    assert.deepEqual(lease.writes.receipt, { ...receipt, action, expiresAt });
    lease.grant.resolve({});
    lease.operation.resolve({});
    assert.deepEqual(await pending, { expiresAt });
    await assertGrantFailureWins(leaseHarness(action));
    await assertReceiptFailureSurfaces(leaseHarness(action));
  });
}

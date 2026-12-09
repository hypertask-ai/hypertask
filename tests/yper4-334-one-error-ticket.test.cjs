const test = require('node:test');
const assert = require('node:assert/strict');
const { loadModule } = require('./helpers/loadModule.cjs');

function loadReporter({ posthogCaptured, sectionTitle = 'Bugs' }) {
  const calls = { posthog: 0, tickets: [] };
  const redis = { set: async () => 'OK', incr: async () => 1, expire: async () => 1 };
  const prisma = {
    section: { findMany: async () => [{ id: 4389, section_title: sectionTitle }] },
    label: { findFirst: async () => ({ id: 3 }) },
  };
  const stubs = {
    '@/lib/prisma': { __esModule: true, default: prisma },
    '@/lib/flags': {},
    '@/lib/redis': { getRedis: async () => redis },
    '@/lib/mcp/tasks/services': {
      validateProjectAccess: async () => ({ project: { uniqueIdentifier: 'HTPR', teamId: 1 } }),
      createTask: async (task) => { calls.tickets.push(task); },
    },
    './symbolicateStack': { symbolicateStack: async (stack) => ({ stack, resolvedFrames: 0 }) },
    '@/lib/telemetry/posthogErrorTracking': {
      capturePostHogException: async () => { calls.posthog += 1; return posthogCaptured; },
    },
  };
  const { reportError } = loadModule('src/lib/errors/reportError.ts', stubs, { globals: { process: { env: { NODE_ENV: 'production', VERCEL_ENV: 'production', ERROR_BOARD_PROJECT_ID: '15' } }, console: { log() {}, error() {} } } });
  return { reportError, calls };
}

const report = { message: 'yper4-334 canary', stack: 'Error: yper4-334 canary\n    at handler (route.ts:1:1)', source: 'server' };

test('an error PostHog captured files no ticket from the older reporter', async () => {
  const { reportError, calls } = loadReporter({ posthogCaptured: true });
  await reportError(report);
  assert.equal(calls.posthog, 1);
  assert.equal(calls.tickets.length, 0);
});

test('an error PostHog missed still gets one ticket from the older reporter', async () => {
  const { reportError, calls } = loadReporter({ posthogCaptured: false });
  await reportError(report);
  assert.equal(calls.posthog, 1);
  assert.equal(calls.tickets.length, 1);
  assert.equal(calls.tickets[0].projectId, 15);
});

test('an error PostHog missed reaches product intake after the Backlog rename', async () => {
  const { reportError, calls } = loadReporter({ posthogCaptured: false, sectionTitle: 'Backlog' });
  await reportError(report);
  assert.equal(calls.tickets.length, 1);
  assert.equal(calls.tickets[0].projectId, 15);
  assert.equal(calls.tickets[0].sectionId, 4389);
});

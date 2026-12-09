const test = require('node:test');
const assert = require('node:assert/strict');
const { loadModule } = require('./helpers/loadModule.cjs');

test('tracker failures do not leak usage payloads', async () => {
  const reports = [];
  const tracker = { reportError: async (report) => { reports.push(report); throw new Error('tracker unavailable'); } };
  const { logAiUsage } = loadModule('src/app/api/ai/_lib/aiUsage.ts', {
    '@/lib/prisma': { default: { aiUsage: { create: async () => { throw new Error('private prompt echoed by DB'); } } } },
    '@/lib/errors/reportError': tracker,
  });
  await logAiUsage({ userId: 7, provider: 'claude', model: 'claude-sonnet-5.5', feature: 'chat', inputTokens: 10 });
  assert.equal(reports.at(-1).message, 'AI usage persistence failed');
  assert.ok(!JSON.stringify(reports).includes('private prompt'));
});

test('chat API tracking does not persist provider-echoed prompt or reply bodies', async () => {
  const reports = [];
  const { reportHandledChatError } = loadModule('src/lib/ai/chatStream/errors.ts', {
    '@/app/api/ai/_lib/aiFunding': require('./helpers/ai-funding-stub.cjs').createAiFundingStub(),
    '@/lib/api/errorMessage': { toErrorMessage: () => 'private echoed prompt' },
    '@/lib/errors/reportError': { reportError: async (report) => reports.push(report) },
    '@/lib/ai/tools/constants': { SSE_HEADERS: {} },
    '@/lib/flags/definitions/htpr-7754-deepseek-auth-refusal': loadModule('src/lib/flags/definitions/htpr-7754-deepseek-auth-refusal.ts'),
  });
  await reportHandledChatError(Object.assign(new Error('private echoed reply'), { statusCode: 500 }), 'model-stream', { model: 'claude-sonnet-5.5' });
  assert.equal(reports.length, 1);
  assert.equal(reports[0].message, 'AI chat request failed (upstream_server_error)');
  assert.equal(reports[0].extra.errorClass, 'upstream_server_error');
  assert.ok(!JSON.stringify(reports).includes('private echoed'));
});

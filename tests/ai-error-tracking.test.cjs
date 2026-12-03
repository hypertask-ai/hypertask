const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');
const root = path.resolve(__dirname, '..');
const load = require('jiti')(__filename, { alias: { '@': path.join(root, 'src') }, fsCache: false });

function isolatedModule(file, stubs) {
  const filename = path.join(root, file);
  const code = ts.transpileModule(fs.readFileSync(filename, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
  const loadedModule = { exports: {} };
  vm.runInNewContext(code, { module: loadedModule, exports: loadedModule.exports, require: (id) => stubs[id] ?? require(id), process, console }, { filename });
  return loadedModule.exports;
}

test('tracker failures do not leak usage payloads', async () => {
  const reports = [];
  const tracker = { reportError: async (report) => { reports.push(report); throw new Error('tracker unavailable'); } };
  const { logAiUsage } = isolatedModule('src/app/api/ai/_lib/aiUsage.ts', {
    '@/lib/prisma': { default: { aiUsage: { create: async () => { throw new Error('private prompt echoed by DB'); } } } },
    '@/lib/errors/reportError': tracker,
  });
  await logAiUsage({ userId: 7, provider: 'claude', model: 'claude-sonnet-5.5', feature: 'chat', inputTokens: 10 });
  assert.equal(reports.at(-1).message, 'AI usage persistence failed');
  assert.ok(!JSON.stringify(reports).includes('private prompt'));
});

test('chat API tracking does not persist provider-echoed prompt or reply bodies', async () => {
  const reports = [];
  const { reportHandledChatError } = isolatedModule('src/lib/ai/chatStream/errors.ts', {
    '@/app/api/ai/_lib/aiFunding': require('./helpers/ai-funding-stub.cjs').createAiFundingStub(),
    '@/lib/api/errorMessage': { toErrorMessage: () => 'private echoed prompt' },
    '@/lib/errors/reportError': { reportError: async (report) => reports.push(report) },
    '@/lib/ai/tools/constants': { SSE_HEADERS: {} },
    '@/lib/flags/definitions/htpr-7754-deepseek-auth-refusal': load(path.join(root, 'src/lib/flags/definitions/htpr-7754-deepseek-auth-refusal.ts')),
  });
  await reportHandledChatError(Object.assign(new Error('private echoed reply'), { statusCode: 500 }), 'model-stream', { model: 'claude-sonnet-5.5' });
  assert.equal(reports.length, 1);
  assert.equal(reports[0].message, 'AI chat request failed (upstream_server_error)');
  assert.equal(reports[0].extra.errorClass, 'upstream_server_error');
  assert.ok(!JSON.stringify(reports).includes('private echoed'));
});

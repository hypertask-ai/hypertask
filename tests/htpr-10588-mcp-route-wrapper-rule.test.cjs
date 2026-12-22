const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { Linter } = require('eslint');
const tsParser = require('@typescript-eslint/parser');

const root = path.join(__dirname, '..');

async function lint(code, file) {
  const { mcpRouteWrapperRule } = await import('../eslint-local-rules/mcp-route-wrapper.mjs');
  const config = [{ files: ['**/*.ts'], languageOptions: { parser: tsParser }, plugins: { mcp: { rules: { wrapped: mcpRouteWrapperRule } } }, rules: { 'mcp/wrapped': 'error' } }];
  const messages = new Linter().verify(code, config, { filename: path.join(root, file) });
  assert.deepEqual(messages.filter(message => message.fatal), [], file);
  return messages;
}

const OPERATION = 'src/lib/mcp/operations/example/operation.ts';
const ROUTE = 'src/app/api/mcp/example/route.ts';

test('wrapped handlers and thin re-exports pass', async () => {
  for (const code of [
    "import { wrapMcpRoute } from '@/lib/mcp/routeWrapper'\nexport const GET = wrapMcpRoute(async () => new Response())",
    'export async function POST(request: Request) {\n  return wrapMcpRoute(async (request: Request) => { return new Response() })(request)\n}',
    'export const PATCH = (request: Request) => wrapMcpRoute(handler)(request)',
    'const handler = wrapMcpRoute(run)\nexport { handler as DELETE }',
    'export const { GET } = { GET: wrapMcpRoute(getAgent) }',
    "export { GET, POST } from '@/lib/mcp/operations/tasks/operation'",
    "import { GET as executeGET } from '@/lib/mcp/operations/tasks/operation'\nexport const GET = executeGET",
    "import { GET as executeGET } from '@/lib/mcp/operations/agents/operation'\nexport const { GET } = { GET: executeGET }",
    'export const runtime = "nodejs"\nexport async function helper() { return 1 }',
  ]) {
    assert.deepEqual(await lint(code, OPERATION), [], code);
    assert.deepEqual(await lint(code, ROUTE), [], code);
  }
});

test('raw, aliased, partly wrapped and outside-imported handlers fail with the wrapMcpRoute fix', async () => {
  for (const code of [
    'export async function GET(request: Request) { return new Response() }',
    'export const POST = async (request: Request) => new Response()',
    'const handler = async () => new Response()\nexport const PUT = handler',
    'async function DELETE() { return new Response() }\nexport { DELETE }',
    'export async function PATCH(request: Request) {\n  if (request.method) return new Response()\n  return wrapMcpRoute(handler)(request)\n}',
    'export async function GET(request: Request) { const run = () => wrapMcpRoute(handler)(request); return new Response() }',
    "import { POST as raw } from '@/lib/mcp/tasks/cardActionHandler'\nexport const POST = raw",
    "import { helper } from '@/lib/mcp/operations/tasks/helpers'\nexport const GET = helper",
    "export const POST = commentSaveOperation('pin')",
    "export { POST } from '@/lib/mcp/tasks/cardActionHandler'",
    "export { helper as GET } from '@/lib/mcp/operations/tasks/helpers'",
    "export * from '@/lib/mcp/tasks/cardActionHandler'",
  ]) {
    for (const file of [OPERATION, ROUTE]) {
      const messages = await lint(code, file);
      assert.equal(messages.length, 1, `${file}: ${code}`);
      assert.equal(messages[0].ruleId, 'mcp/wrapped');
      assert.match(messages[0].message, /must be wrapMcpRoute\(handler\) from @\/lib\/mcp\/routeWrapper/);
    }
  }
});

test('every real MCP route and operation file lints with zero mcp-route-wrapper errors and no exceptions', async () => {
  const { mcpRouteWrapperLintConfig } = await import('../eslint-local-rules/mcp-route-wrapper.mjs');
  const config = [{ ...mcpRouteWrapperLintConfig, languageOptions: { parser: tsParser } }];
  const linter = new Linter();
  const walk = dir => fs.readdirSync(dir, { withFileTypes: true }).flatMap(entry => entry.isDirectory() ? walk(path.join(dir, entry.name)) : [path.join(dir, entry.name)]);
  for (const dir of ['src/app/api/mcp', 'src/lib/mcp/operations']) {
    const files = walk(path.join(root, dir)).filter(file => /\.(ts|tsx|js|mjs|cjs)$/.test(file));
    assert.ok(files.length > 20, dir);
    for (const file of files) {
      assert.deepEqual(linter.verify(fs.readFileSync(file, 'utf8'), config, { filename: file, allowInlineConfig: false }), [], path.relative(root, file));
    }
    const raw = '// eslint-disable-next-line\nexport async function OPTIONS() { return new Response() }';
    assert.equal(linter.verify(raw, config, { filename: files[0], allowInlineConfig: false }).length, 1, dir);
  }
});

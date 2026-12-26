const test = require('node:test')
const assert = require('node:assert/strict')
const { loadModule } = require('./helpers/loadModule.cjs')

const stubs = {
  'next/server': { NextResponse: Response },
  '@/lib/mcp/routeWrapper': {
    wrapMcpRoute: handler => handler,
    validateMcpRouteAuth: async () => ({ user: { id: 6 }, agentId: null }),
    checkMcpRouteRateLimit: async () => null,
  },
  '@/lib/mcp/auth': {},
  '@/lib/planLimits': { isPlanLimitReachedError: () => false },
  '@/lib/mcp/agents/readRoleGuard': { requireAgentWriteRole: async () => null },
  '@/app/api/ai/_lib/skillAccess': {
    getAccessibleSkill: async () => assert.fail('invalid id must not load a skill'),
    assertSkillScopeAccess: async () => ({ userId: 6, projectId: null }),
    skillErrorResponse: () => assert.fail('typed refusal must bypass legacy errors'),
  },
  '@/app/api/ai/_lib/customInstructions': {},
  '@/app/api/ai/_lib/skillMarkdown': { slugifySkill: value => value },
  '@/lib/prisma': {},
  '@/lib/flags': {},
  '@/utils/controllers/projects/getAllIncludes': {},
}

const cases = [
  ['skills/[skill_id]', 'GET', { params: Promise.resolve({ skill_id: 'invalid' }) },
    'skill_id', 'invalid_field', 'Invalid skill id'],
  ['skills', 'GET', undefined,
    'project_id', 'invalid_field', 'project_id must be a positive integer'],
  ['skills', 'POST', undefined, 'name', 'missing_field', 'Skill name is required'],
]
for (const [operation, method, context, field, code, error] of cases) {
  test(`${operation} ${method} returns a typed ${field} refusal`, async () => {
    const operations = loadModule(`src/lib/mcp/operations/${operation}/operation.ts`, stubs)
    const request = {
      nextUrl: { searchParams: new URLSearchParams('project_id=invalid') },
      json: async () => ({ slug: 'example', body: 'Skill instructions' }),
    }
    const response = await operations[method](request, context)
    assert.equal(response.status, 400)
    const { type, title, status, detail, instance, ...legacy } = await response.json()
    assert.deepEqual(legacy, { success: false, error, code, field })
  })
}

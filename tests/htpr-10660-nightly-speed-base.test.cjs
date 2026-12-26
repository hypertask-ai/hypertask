const test = require('node:test')
const assert = require('node:assert/strict')
const { execFileSync } = require('node:child_process')
const { mkdtempSync, readFileSync, rmSync } = require('node:fs')
const { tmpdir } = require('node:os')
const path = require('node:path')
const yaml = require('js-yaml')

const workflow = yaml.load(readFileSync(path.join(__dirname, '../.github/workflows/mcp-api-speed.yml'), 'utf8'))

test('nightly runs are scheduled daily with the comparison gate on', () => {
  assert.deepEqual(workflow.on.schedule, [{ cron: '15 4 * * *' }])
  const gate = workflow.jobs.measure.steps.find((step) => step.env?.GATE)
  assert.equal(gate.env.GATE, "${{ github.event_name == 'schedule' || inputs.gate }}")
  assert.equal(gate.if, "github.event_name == 'schedule' || inputs.compare_base")
})

test('the nightly base step moves to the newest commit older than 48 hours', (context) => {
  const cwd = mkdtempSync(path.join(tmpdir(), 'nightly-base-'))
  context.after(() => rmSync(cwd, { recursive: true, force: true }))
  const git = (args, env = {}) => execFileSync('git', args, { cwd, encoding: 'utf8', env: { ...process.env, ...env } }).trim()
  git(['init', '-q'])
  const [, expected] = [96, 60, 12, 1].map((hoursAgo) => {
    const date = new Date(Date.now() - hoursAgo * 3_600_000).toISOString()
    git(['-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.com', '-c', 'core.hooksPath=/dev/null', 'commit', '-q', '--allow-empty', '-m', `${hoursAgo}h`], { GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date })
    return git(['rev-parse', 'HEAD'])
  })
  const step = workflow.jobs.build.steps.find((entry) => entry['working-directory'] === 'app-base')
  assert.equal(step.if, "github.event_name == 'schedule' && matrix.target == 'base'")
  execFileSync('bash', ['-eo', 'pipefail', '-c', step.run], { cwd, stdio: 'pipe' })
  assert.equal(git(['rev-parse', 'HEAD']), expected)
})

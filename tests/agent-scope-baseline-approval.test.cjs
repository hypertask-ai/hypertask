const test = require('node:test')
const assert = require('node:assert/strict')
const path = require('node:path')
const { pathToFileURL } = require('node:url')
const { existsSync, readFileSync, readdirSync, mkdtempSync, mkdirSync, writeFileSync, rmSync } = require('node:fs')
const { execFileSync, spawnSync } = require('node:child_process')
const { tmpdir } = require('node:os')

const load = () => import(pathToFileURL(path.join(__dirname, '../.github/scripts/agent-scope/baseline-approval.mjs')).href)
const URL_A = 'https://app.hypertask.ai/detail/project-15/7496'
const URL_B = 'https://app.hypertask.ai/detail/project-4060/123'
const entry = { path: 'src/app/api/example/route.ts', call: 'prisma.task.count({})', occurrence: 1, ticket: 'https://app.hypertask.ai/detail/project-15/7508', owner: 'HT Product Lead', expires: '2027-01-19', approvedIn: URL_A }
const json = entries => JSON.stringify(entries)

function checkoutPr(t, file, { before = [], production = [entry], head = before, merged = head, merge = true } = {}) {
  const directory = mkdtempSync(path.join(tmpdir(), 'agent-scope-approval-'))
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  const repository = path.join(directory, 'origin')
  const checkout = path.join(directory, 'checkout')
  mkdirSync(repository)
  const git = (...args) => execFileSync('git', args, { cwd: repository, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()
  const writeEntries = entries => {
    mkdirSync(path.dirname(path.join(repository, file)), { recursive: true })
    writeFileSync(path.join(repository, file), json(entries))
  }
  git('init', '-b', 'production')
  git('config', 'user.name', 'Approval test')
  git('config', 'user.email', 'approval-test@example.invalid')
  writeEntries(before)
  git('add', '.')
  git('commit', '-m', 'Original base')
  const baseSha = git('rev-parse', 'HEAD')
  git('checkout', '-b', 'pull-request')
  writeFileSync(path.join(repository, 'pr.txt'), 'PR change')
  writeEntries(head)
  git('add', '.')
  git('commit', '-m', 'PR changes')
  const headSha = git('rev-parse', 'HEAD')
  git('checkout', 'production')
  writeEntries(production)
  writeFileSync(path.join(repository, 'production.txt'), 'Production moved on')
  git('add', '.')
  git('commit', '-m', 'Production changes')
  const productionSha = git('rev-parse', 'HEAD')
  if (merge) {
    writeEntries(merged)
    writeFileSync(path.join(repository, 'pr.txt'), 'PR change')
    git('add', '.')
    const tree = git('write-tree')
    const mergeSha = git('commit-tree', tree, '-p', productionSha, '-p', headSha, '-m', 'PR merge')
    git('checkout', '-b', 'pr-merge', mergeSha)
  }
  execFileSync('git', ['clone', '--no-tags', '--depth=1', '--branch', merge ? 'pr-merge' : 'pull-request', pathToFileURL(repository).href, checkout], { stdio: 'pipe' })
  const eventPath = path.join(directory, 'event.json')
  const mockPath = path.join(directory, 'mock.cjs')
  const markerPath = path.join(directory, 'fetch-marker')
  writeFileSync(mockPath, `global.fetch = async () => { require('node:fs').writeFileSync(process.env.MOCK_FETCH_MARKER, 'called'); return { ok: true, json: async () => JSON.parse(process.env.MOCK_PR) } }`)
  return {
    git: (...args) => execFileSync('git', args, { cwd: checkout, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim(),
    run(body = '', base = baseSha, liveBody = body, overrides = {}) {
      const metadata = { number: 42, head: { sha: headSha }, base: { sha: base, repo: { full_name: 'example/repo' } } }
      writeFileSync(eventPath, json({ number: 42, repository: { full_name: 'example/repo' }, pull_request: { ...metadata, body } }))
      const env = { ...process.env, GITHUB_EVENT_PATH: eventPath, BASE_SHA: base, GITHUB_REPOSITORY: 'example/repo', GITHUB_TOKEN: 'fixture', MOCK_FETCH_MARKER: markerPath, MOCK_PR: json({ ...metadata, body: liveBody }), ...overrides }
      for (const name of Object.keys(overrides)) if (overrides[name] === undefined) delete env[name]
      return spawnSync(process.execPath, ['--require', mockPath, path.join(__dirname, '../.github/scripts/agent-scope/baseline-approval.mjs')], {
        cwd: checkout,
        env,
        encoding: 'utf8',
      })
    },
    markerPath,
    productionSha,
  }
}

for (const [name, kind] of [['baseline', 'debt'], ['exceptions', 'exception']]) {
  const file = `.github/scripts/agent-scope/agent-scope-${name}.json`
  const files = (base, head) => [{ file, base: base === null ? null : json(base), head: head === null ? null : json(head) }]
  const line = `Agent scope ${kind} approved: ${URL_A}`

  test(`${kind}: still refused: a new PR entry needs approval after production moved on`, t => {
    const added = { ...entry, occurrence: 2, approvedIn: URL_B }
    const pr = checkoutPr(t, file, { head: [added], merged: [entry, added] })
    assert.equal(pr.git('rev-parse', '--is-shallow-repository'), 'true')
    assert.throws(() => pr.git('cat-file', '-e', pr.productionSha))
    const refused = pr.run()
    assert.equal(refused.status, 1, refused.stderr)
    assert.match(refused.stderr, new RegExp(`The PR body must contain the line: Agent scope ${kind} approved: ${URL_B}`))
    assert.equal(refused.stderr.split(URL_A).length, 1, refused.stderr)
    const approved = pr.run(`Agent scope ${kind} approved: ${URL_B}`)
    assert.equal(approved.status, 0, approved.stderr)
  })

  test(`${kind}: now allowed: production-only entries on an old branch need no PR approval`, t => {
    const pr = checkoutPr(t, file, { merged: [entry] })
    const result = pr.run()
    assert.equal(result.status, 0, result.stderr)
    assert.match(result.stdout, /Agent scope approval passed/)
    assert.equal(result.stderr, '')
  })

  test(`${kind}: an edited watched file still verifies live metadata before approving`, t => {
    const pr = checkoutPr(t, file, { production: [], head: [entry] })
    const spoofed = json({ number: 42, head: { sha: 'b'.repeat(40) }, base: { sha: pr.productionSha, repo: { full_name: 'example/repo' } }, body: line })
    const result = pr.run('', undefined, '', { MOCK_PR: spoofed })
    assert.equal(result.status, 1, result.stderr)
    assert.match(result.stderr, /Current pull request metadata is invalid or has changed/)
    assert.equal(existsSync(pr.markerPath), true)
    assert.doesNotMatch(result.stdout, /approval passed/)
  })

  test(`${kind}: reruns use the live body instead of the event body`, t => {
    const pr = checkoutPr(t, file, { production: [], head: [entry] })
    const added = pr.run('', undefined, line)
    assert.equal(added.status, 0, added.stderr)
    const removed = pr.run(line, undefined, '')
    assert.equal(removed.status, 1, removed.stderr)
    assert.match(removed.stderr, /The PR body must contain the line/)
  })

  test(`${kind}: changes to an existing entry still need approval`, t => {
    const pr = checkoutPr(t, file, { before: [entry], head: [{ ...entry, expires: '2027-02-01' }] })
    const refused = pr.run()
    assert.equal(refused.status, 1, refused.stderr)
    assert.match(refused.stderr, new RegExp(`Agent scope ${kind} approved:`))
    assert.equal(pr.run(line).status, 0)
  })

  test(`${kind}: a head checkout deepens history and compares against its merge base`, t => {
    const pr = checkoutPr(t, file, { head: [entry], merge: false })
    const result = pr.run('', pr.productionSha)
    assert.equal(result.status, 1, result.stderr)
    assert.match(result.stderr, new RegExp(`The PR body must contain the line: Agent scope ${kind} approved:`))
    assert.equal(pr.run(line, pr.productionSha).status, 0)
  })

  test(`${kind}: an undeterminable base fails closed`, t => {
    const pr = checkoutPr(t, file, { merge: false })
    pr.git('remote', 'remove', 'origin')
    const result = pr.run()
    assert.equal(result.status, 1)
    assert.match(result.stderr, /::error::.*Unable to fetch history to determine the PR merge base/)
    assert.doesNotMatch(result.stdout, /approval passed/)
  })

  test(`${kind}: initial creation, unchanged entries, reordering and removals are free`, async () => {
    const { checkApproval } = await load()
    for (const change of [files(null, [entry]), files([entry], [entry]), files([entry], []), files([entry], null)]) {
      assert.deepEqual(checkApproval(change, ''), { failures: [], approvals: [] })
    }
    const other = { ...entry, occurrence: 2 }
    assert.deepEqual(checkApproval(files([entry, other], [other, entry]), '').failures, [])
    assert.deepEqual(checkApproval(files([entry], [Object.fromEntries(Object.entries(entry).reverse())]), '').failures, [])
  })

  test(`${kind}: every added or changed entry requires the exact approval line`, async () => {
    const { checkApproval } = await load()
    for (const change of [files([], [entry]), files([entry], [{ ...entry, expires: '2027-02-01' }]), files([entry], [{ ...entry, sha256: 'a'.repeat(64) }])]) {
      assert.match(checkApproval(change, '').failures[0], new RegExp(`Agent scope ${kind} approved:`))
      assert.deepEqual(checkApproval(change, `Summary\n${line}\n`).failures, [])
      assert.equal(checkApproval(change, `prefix ${line}`).failures.length, 1)
      assert.equal(checkApproval(change, `${line} extra`).failures.length, 1)
      assert.equal(checkApproval(change, `Agent scope ${kind === 'debt' ? 'exception' : 'debt'} approved: ${URL_A}`).failures.length, 1)
    }
  })

  test(`${kind}: malformed URLs fail even when repeated in the body`, async () => {
    const { checkApproval } = await load()
    for (const approvedIn of [undefined, 'HTPR-7496', `${URL_A}/extra`, URL_A.replace('https:', 'http:')]) {
      assert.match(checkApproval(files([], [{ ...entry, approvedIn }]), `Agent scope ${kind} approved: ${approvedIn}`).failures[0], /valid approvedIn/)
    }
  })

  test(`${kind}: distinct changed entries need their own ticket approval`, async () => {
    const { checkApproval } = await load()
    const changes = files([], [entry, { ...entry, occurrence: 2, approvedIn: URL_B }])
    assert.equal(checkApproval(changes, line).failures.length, 1)
    assert.deepEqual(checkApproval(changes, `${line}\r\nAgent scope ${kind} approved: ${URL_B}`).failures, [])
    assert.throws(() => checkApproval([{ file, base: '{', head: '[]' }], ''))
  })
}

test('unchanged watched files pass without a token and make no REST call', t => {
  const file = '.github/scripts/agent-scope/agent-scope-baseline.json'
  const pr = checkoutPr(t, file, { production: [] })
  const result = pr.run('', undefined, '', { GITHUB_TOKEN: undefined })
  assert.equal(result.status, 0, result.stderr)
  assert.match(result.stdout, /Agent scope approval passed/)
  assert.equal(result.stderr, '')
  assert.equal(existsSync(pr.markerPath), false)
})

test('live PR metadata and API failures fail closed', async () => {
  const { currentBody } = await load()
  const sha = 'a'.repeat(40)
  const metadata = { number: 42, head: { sha }, base: { repo: { full_name: 'example/repo' } }, body: 'approved' }
  const event = { number: 42, repository: { full_name: 'example/repo' }, pull_request: metadata }
  const request = pr => async (url, options) => {
    assert.equal(url, 'https://api.github.com/repos/example/repo/pulls/42')
    assert.equal(options.headers.Authorization, 'Bearer fixture')
    return { ok: true, json: async () => pr }
  }
  assert.equal(await currentBody(event, 'example/repo', 'fixture', request(metadata)), 'approved')
  for (const pr of [
    { ...metadata, number: 43 },
    { ...metadata, base: { repo: { full_name: 'other/repo' } } },
    { ...metadata, head: { sha: 'b'.repeat(40) } },
    { ...metadata, body: undefined },
    null,
  ]) await assert.rejects(currentBody(event, 'example/repo', 'fixture', request(pr)))
  for (const failed of [
    async () => { throw new Error('network') },
    async () => ({ ok: false }),
    async () => ({ ok: true, json: async () => { throw new Error('invalid JSON') } }),
  ]) await assert.rejects(currentBody(event, 'example/repo', 'fixture', failed))
  await assert.rejects(currentBody(event, 'example/repo', '', request(metadata)))
  await assert.rejects(currentBody({ ...event, number: 43 }, 'example/repo', 'fixture', request(metadata)))
})

const source = file => readFileSync(path.join(__dirname, '..', file), 'utf8')

test('agent scope runs after dependency restore/install even on a cache hit, as one static gate', () => {
  const workflow = source('.github/workflows/ci-tests.yml')
  const job = workflow.slice(workflow.indexOf('  ci-checks:'), workflow.indexOf('  ci-test:'))
  const prepare = workflow.slice(workflow.indexOf('  ci-prepare:'), workflow.indexOf('  ci-checks:'))
  const launcher = job.slice(job.indexOf('      - name: Run independent static checks'), job.indexOf('      - name: Save agent scope pip cache'))
  const guard = launcher.match(/^          lane_agent_board_scope\(\) \{\n[\s\S]*?\n          \}$/m)?.[0]
  assert.ok(guard)
  assert.ok(job.indexOf('name: Restore node_modules cache') < job.indexOf('name: Run independent static checks'))
  assert.ok(job.indexOf('name: Install dependencies') < job.indexOf('name: Run independent static checks'))
  assert.ok(job.indexOf('name: Generate Prisma client') < job.indexOf('name: Run independent static checks'))
  assert.match(job, /^    if: needs\.ci-prepare\.outputs\.run_tests == 'true' \|\| needs\.ci-prepare\.outputs\.boundary_needed == 'true'$/m)
  assert.match(launcher, /if \[ "\$RUN_TESTS" = "true" \]; then\n(?:.*\n)*? *run_lane agent-board-scope\n/)
  assert.doesNotMatch(guard, /cache-hit|continue-on-error|setup-python/)
  assert.match(guard, /"\$PY312" -m venv "\$RUNNER_TEMP\/agent-scope-venv"/)
  assert.match(guard, /sys.version_info\[:2\] == \(3, 12\)/)
  assert.match(guard, /pip install --require-hashes -r .github\/scripts\/agent-scope\/requirements.txt/)
  assert.match(guard, /run.py --self-test\n\s+python .github\/scripts\/agent-scope\/run.py\n/)
  assert.match(launcher, /SEMGREP_SEND_METRICS: "off"/)
  assert.match(launcher, /SEMGREP_ENABLE_VERSION_CHECK: "0"/)
  const approval = prepare.match(/      - name: Agent scope debt needs a recorded approval\n[\s\S]*?(?=\n      - )/)?.[0]
  assert.ok(approval)
  assert.match(approval, /if: github.event_name == 'pull_request'/)
  assert.match(approval, /GITHUB_TOKEN: \$\{\{ github.token \}\}/)
  assert.match(approval, /BASE_SHA: \$\{\{ github.event.pull_request.base.sha \}\}/)
  assert.match(approval, /run: node .github\/scripts\/agent-scope\/baseline-approval.mjs/)
  assert.ok(prepare.indexOf('name: Determine change scope') < prepare.indexOf(approval))
  assert.match(job, /uses: actions\/cache\/restore@0057852bfaa89a56745cba8c7296529d2fc39830[\s\S]*?key: agent-scope-pip-.*hashFiles\('\.github\/scripts\/agent-scope\/requirements.txt'\)/)
})

test('fixtures cannot enter tsc, ESLint or the src inventory and the parser helpers stay explicit', () => {
  const directory = path.join(__dirname, '../.github/scripts/agent-scope/fixtures')
  assert.ok(readdirSync(directory).length >= 6)
  for (const file of readdirSync(directory)) assert.ok(file.endsWith('.ts.fixture'), file)
  const rule = source('.github/scripts/agent-scope/agent-scope.yml')
  for (const helper of ['getProjectWhere', 'getProjectListingWhere', 'projectContentAccessWhere', 'taskWriteAccessWhere', 'savedViewBoardAccessWhere']) {
    assert.ok(rule.includes(`<... ${helper}(...) ...>`), helper)
  }
  assert.doesNotMatch(rule, /getTaskWhere|nosemgrep|exclude:/)
  assert.match(source('.github/scripts/agent-scope/requirements.txt'), /^semgrep==1\.140\.0 \\/m)
  assert.match(source('.github/scripts/agent-scope/requirements.txt'), /^pydantic==2\.11\.9 \\/m)
})

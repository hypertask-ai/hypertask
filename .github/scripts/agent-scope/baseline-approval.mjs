#!/usr/bin/env node
import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'

export const TICKET_URL = /^https:\/\/app\.hypertask\.ai\/detail\/project-\d+\/\d+$/
export const WATCHED = {
  '.github/scripts/agent-scope/agent-scope-baseline.json': 'debt',
  '.github/scripts/agent-scope/agent-scope-exceptions.json': 'exception',
}
const key = entry => JSON.stringify([entry.path, entry.call, entry.occurrence])
const canonical = value => JSON.stringify(Object.fromEntries(Object.entries(value).sort(([a], [b]) => a.localeCompare(b))))

export function checkApproval(files, prBody) {
  const failures = []
  const approvals = new Set()
  for (const { file, base, head } of files) {
    const kind = WATCHED[file]
    if (!kind || base === null) continue
    const before = new Map(JSON.parse(base).map(entry => [key(entry), entry]))
    const after = head === null ? [] : JSON.parse(head)
    for (const entry of after) {
      const identity = key(entry)
      if (before.has(identity) && canonical(before.get(identity)) === canonical(entry)) continue
      const url = entry.approvedIn
      if (typeof url !== 'string' || !TICKET_URL.test(url)) {
        failures.push(`${file}: ${identity} changed without a valid approvedIn full ticket URL.`)
        continue
      }
      const line = `Agent scope ${kind} approved: ${url}`
      if (!String(prBody ?? '').split(/\r?\n/).some(text => text.trim() === line)) {
        failures.push(`The PR body must contain the line: ${line}`)
      }
      approvals.add(line)
    }
  }
  return { failures, approvals: [...approvals] }
}

function gitShow(sha, file) {
  const paths = execFileSync('git', ['ls-tree', '--name-only', sha, '--', file], { encoding: 'utf8' })
  if (!paths.trim()) return null
  return execFileSync('git', ['show', `${sha}:${file}`], { encoding: 'utf8' })
}

function comparisonBase(baseSha) {
  const head = execFileSync('git', ['cat-file', '-p', 'HEAD'], { encoding: 'utf8' })
  const parents = [...head.split('\n\n', 1)[0].matchAll(/^parent ([0-9a-f]{40})$/gm)].map(match => match[1])
  if (parents.length === 2) {
    const firstParent = parents[0]
    try {
      execFileSync('git', ['cat-file', '-e', `${firstParent}^{commit}`], { stdio: 'ignore' })
    } catch {
      try {
        execFileSync('git', ['fetch', '--no-tags', '--depth=1', 'origin', firstParent], { stdio: 'pipe' })
      } catch {
        throw new Error('Unable to fetch the PR merge commit first parent for the approval comparison.')
      }
    }
    return firstParent
  }
  const headSha = execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim()
  for (const deepen of [0, 50, 200, 1000]) {
    if (deepen) {
      try {
        execFileSync('git', ['fetch', '--no-tags', `--deepen=${deepen}`, 'origin', baseSha, headSha], { stdio: 'pipe' })
      } catch {
        throw new Error('Unable to fetch history to determine the PR merge base for the approval comparison.')
      }
    }
    try {
      return execFileSync('git', ['merge-base', baseSha, headSha], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim()
    } catch {}
  }
  throw new Error('Unable to determine the PR merge base for the approval comparison after bounded history fetching.')
}

export async function currentBody(event, repository, token, request = fetch) {
  const number = event.number
  const head = event.pull_request?.head?.sha
  if (!Number.isSafeInteger(number) || number < 1 || event.pull_request?.number !== number ||
      typeof repository !== 'string' || !/^[\w.-]+\/[\w.-]+$/.test(repository) ||
      event.repository?.full_name !== repository || event.pull_request?.base?.repo?.full_name !== repository ||
      !/^[0-9a-f]{40}$/.test(head ?? '') || !token) {
    throw new Error('Missing or invalid pull request identity or token.')
  }
  let pr
  try {
    const response = await request(`https://api.github.com/repos/${repository}/pulls/${number}`, {
      headers: { Authorization: `Bearer ${token}`, Accept: 'application/vnd.github+json' },
      redirect: 'error',
      signal: AbortSignal.timeout(15000),
    })
    if (!response.ok) throw new Error()
    pr = await response.json()
  } catch {
    throw new Error('Unable to read current pull request from GitHub.')
  }
  if (pr?.number !== number || pr?.base?.repo?.full_name !== repository || pr?.head?.sha !== head ||
      (pr.body !== null && typeof pr.body !== 'string')) {
    throw new Error('Current pull request metadata is invalid or has changed.')
  }
  return pr.body
}

async function main() {
  const event = JSON.parse(readFileSync(process.env.GITHUB_EVENT_PATH, 'utf8'))
  if (!event.pull_request) {
    console.log('Agent scope approval: not a pull request.')
    return 0
  }
  const baseSha = process.env.BASE_SHA || event.pull_request.base?.sha
  if (!/^[0-9a-f]{40}$/.test(baseSha ?? '')) throw new Error('Missing valid BASE_SHA')
  const base = comparisonBase(baseSha)
  const files = Object.keys(WATCHED).map(file => ({
    file,
    base: gitShow(base, file),
    head: existsSync(file) ? readFileSync(file, 'utf8') : null,
  }))
  if (files.every(({ base: before, head: after }) => before === after)) {
    console.log('Agent scope approval passed.')
    return 0
  }
  const body = await currentBody(event, process.env.GITHUB_REPOSITORY, process.env.GITHUB_TOKEN)
  const { failures, approvals } = checkApproval(files, body)
  for (const failure of failures) console.error(`::error::${failure}`)
  for (const approval of approvals) console.log(approval)
  if (!failures.length) console.log('Agent scope approval passed.')
  return failures.length ? 1 : 0
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    process.exitCode = await main()
  } catch (error) {
    console.error(`::error::Agent scope approval: ${error.message}`)
    process.exitCode = 1
  }
}

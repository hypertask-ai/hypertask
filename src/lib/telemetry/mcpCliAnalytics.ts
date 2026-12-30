import { waitUntil } from '@vercel/functions'
import type { AgentId, UserId } from '@/lib/ids'
import { cliRuntimeFor, isCliOutdated, type McpCliIdentity } from '@/lib/mcp/cliVersion'
import parityContract from '../../../config/parity/contract.json'
import { postHogClient } from './signupAnalytics'

const SEEN_TTL_MS = 60 * 60 * 1000
const MAX_SEEN = 2000
const seenVersions = new Map<string, number>()

function claimSighting(key: string): boolean {
  const now = Date.now()
  const seenAt = seenVersions.get(key)
  if (seenAt !== undefined && now - seenAt < SEEN_TTL_MS) return false
  seenVersions.delete(key)
  if (seenVersions.size >= MAX_SEEN) seenVersions.delete(seenVersions.keys().next().value!)
  seenVersions.set(key, now)
  return true
}

export function recordMcpCliVersion(
  identity: McpCliIdentity,
  tokenFingerprint: string,
  userId: UserId,
  agentId: AgentId | null,
): void {
  try {
    const client = postHogClient()
    if (!client) return
    if (!claimSighting(`${tokenFingerprint}:${identity.client}:${identity.version}`)) return

    const latestVersion = parityContract.latestCliRelease.version
    const capture = client.captureImmediate({
      distinctId: String(userId),
      event: 'mcp_cli_version_seen',
      properties: {
        cli_client: identity.client,
        cli_runtime: cliRuntimeFor(identity.client),
        cli_version: identity.version,
        cli_latest_version: latestVersion,
        cli_outdated: isCliOutdated(identity, latestVersion),
        user_id: userId,
        agent_id: agentId,
        environment: process.env.VERCEL_ENV || process.env.NODE_ENV || 'unknown',
        $process_person_profile: false,
      },
    }).catch(() => {
      console.warn('[mcp-cli-analytics] PostHog capture failed')
    })
    waitUntil(capture)
  } catch {
    console.warn('[mcp-cli-analytics] PostHog capture could not be scheduled')
  }
}

export type McpCliClient = 'hypertask' | 'hypertask-cli' | 'htz'
export type McpCliRuntime = 'rust' | 'node' | 'zig'
export type McpCliIdentity = { client: McpCliClient; version: string }

const CLI_USER_AGENT = /^(hypertask|hypertask-cli|htz)\/(\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?)$/
const CLI_VERSION = /^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?$/
const INSTALL_COMMAND = 'curl -fsSL https://hypertask.ai/install | sh'
const RUNTIMES: Record<McpCliClient, McpCliRuntime> = { hypertask: 'rust', 'hypertask-cli': 'node', htz: 'zig' }

export function identifyMcpCli(userAgent: string | null, cliVersionHeader?: string | null): McpCliIdentity | null {
  const match = userAgent?.match(CLI_USER_AGENT)
  if (match) return { client: match[1] as McpCliClient, version: match[2] }
  return cliVersionHeader && CLI_VERSION.test(cliVersionHeader)
    ? { client: 'hypertask', version: cliVersionHeader }
    : null
}

export function cliRuntimeFor(client: McpCliClient): McpCliRuntime {
  return RUNTIMES[client]
}

function coreVersion(version: string): number[] | null {
  return CLI_VERSION.test(version) ? version.split(/[-+]/)[0].split('.').map(Number) : null
}

export function isCliOutdated(identity: McpCliIdentity, latestRustVersion: string): boolean {
  if (identity.client !== 'hypertask') return true
  const current = coreVersion(identity.version)
  const latest = coreVersion(latestRustVersion)
  if (!current || !latest) return false
  const changed = current.findIndex((part, index) => part !== latest[index])
  return changed !== -1 && current[changed] < latest[changed]
}

export function cliUpgradeNotice(identity: McpCliIdentity, latestRustVersion: string): string | null {
  if (!isCliOutdated(identity, latestRustVersion)) return null
  if (identity.client === 'hypertask') {
    return `Update Hypertask CLI ${identity.version} -> ${latestRustVersion}: run "hypertask update" or "${INSTALL_COMMAND}"`
  }
  return `Legacy Hypertask CLI (${identity.client}/${identity.version}) is retired. Install Rust CLI ${latestRustVersion}: ${INSTALL_COMMAND}`
}

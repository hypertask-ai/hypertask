import type { ToolAnnotations } from '@modelcontextprotocol/sdk/types.js'

type HonestAnnotations = Required<Omit<ToolAnnotations, 'title'>>

export const READ_ONLY_ACTIONS_BY_TOOL: Readonly<Record<string, Readonly<Record<string, boolean>>>> = {
  hypertask_report_feedback: { report: false },
  hypertask_user_context: { hello: true, get: true, profile: false, connections: true, features: true },
  hypertask_tasks: {
    list: true, get: true, context: true, tree: true, next: true, versions: true,
    restore: false, link: false, links: true, unlink: false, create: false, update: false,
    move: false, waiting_on: false, follow: false, archive: false, delete: false, assign: false,
    share: false, share_state: true,
  },
  hypertask_comments: { list: true, add: false, pin: false, star: false, update: false, delete: false },
  hypertask_projects: {
    list: true, manifest: true, playbook: true, create: false, rename: false, members: true,
    archive: false, invite_member: false, get_playbook: true, set_playbook: false, get_instructions: true, set_instructions: false,
    hygiene: true, github_repos: true, set_github_repos: false,
  },
  hypertask_sections: { list: true, get: true, create: false, update: false, delete: false },
  hypertask_labels: { list: true, create: false },
  hypertask_custom_fields: { list: true, set: false },
  hypertask_inbox: { list: true, archive: false, unarchive: false, move_task: false },
  hypertask_pages: { create: false, get: true, update: false, list: true, search: true, versions: true, restore: false, archive: false },
  hypertask_agents: {
    list: true, presence: true, create: false, revoke: false, archive: false, delete: false,
    request_board_access: false, get_board_access_request: true,
  },
  hypertask_tokens: { mint: false, revoke: false },
  hypertask_webhooks: { get: true, configure: false, test: false, replay: false, rotate: false, delete: false },
  hypertask_time: { start: false, stop: false, status: true, running: true, report: true, log: false, pause: false, resume: false },
  hypertask_views: { list: true, get: true, create: false, update: false, delete: false, switch: false },
  hypertask_skills: { list: true, get: true, create: false, update: false, delete: false, import: false },
  hypertask_search: { tasks: true, semantic: true, related: true, help: true },
  hypertask_reports: { list: true, get: true, velocity: true, create: false, update: false, delete: false, status_update: false },
  hypertask_decisions: { create: false, list: true, get: true, answer: false, cancel: false },
  hypertask_drafts: { create: false, list: true, update: false, publish: false, delete: false },
  hypertask_attachments: { attach: false },
}

const DESTRUCTIVE_ACTIONS = new Set(['delete', 'archive', 'revoke', 'remove', 'purge', 'set', 'profile', 'answer', 'cancel'])
const OPEN_WORLD_WRITERS = new Set(['hypertask_webhooks', 'hypertask_attachments', 'hypertask_skills'])

const READ_ONLY: HonestAnnotations = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false }

const ACTIONLESS_TOOL_ANNOTATIONS: Readonly<Record<string, HonestAnnotations>> = {
  hypertask_search_tools: READ_ONLY,
  hypertask_describe_tool: READ_ONLY,
  hypertask_code_search: READ_ONLY,
  hypertask_code_execute: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true },
}

export function isConsolidatedActionReadOnly(toolName: string, action: string): boolean {
  return READ_ONLY_ACTIONS_BY_TOOL[toolName]?.[action] === true
}

export function resolveToolAnnotations(
  toolName: string,
  callableActions: readonly string[] = Object.keys(READ_ONLY_ACTIONS_BY_TOOL[toolName] ?? {}),
): HonestAnnotations {
  const actionless = ACTIONLESS_TOOL_ANNOTATIONS[toolName]
  if (actionless) return { ...actionless }
  if (!callableActions.length) throw new Error(`Missing action classification for ${toolName}`)
  if (callableActions.every((action) => isConsolidatedActionReadOnly(toolName, action))) return { ...READ_ONLY }
  return {
    readOnlyHint: false,
    destructiveHint: callableActions.some((action) => DESTRUCTIVE_ACTIONS.has(action)),
    idempotentHint: false,
    openWorldHint: OPEN_WORLD_WRITERS.has(toolName),
  }
}

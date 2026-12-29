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
const OPEN_WORLD_TOOLS = new Set(['webhooks', 'agent_webhook', 'attachments', 'attach_files', 'skills', 'import_skills'].map((name) => `hypertask_${name}`))

const READ_ONLY: HonestAnnotations = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false }
const ADDITIVE: HonestAnnotations = { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false }
const DESTRUCTIVE: HonestAnnotations = { ...ADDITIVE, destructiveHint: true }

const DISCOVERY_TOOL_ANNOTATIONS: Readonly<Record<string, HonestAnnotations>> = {
  hypertask_search_tools: READ_ONLY,
  hypertask_describe_tool: READ_ONLY,
}

const ACTIONLESS_TOOL_ANNOTATIONS: Readonly<Record<string, HonestAnnotations>> = {
  ...DISCOVERY_TOOL_ANNOTATIONS,
  hypertask_code_search: READ_ONLY,
  hypertask_code_query: READ_ONLY,
  hypertask_code_execute: { ...DESTRUCTIVE, openWorldHint: true },
  hypertask_chat_inbox: { ...ADDITIVE, idempotentHint: true },
  hypertask_chat_reply: { ...ADDITIVE, idempotentHint: true },
}

const LEGACY_TOOL_ANNOTATIONS: Readonly<Record<string, HonestAnnotations>> = Object.fromEntries([
  ...'get_board_access_request agent_presence board_manifest find_related_tasks get_board_playbook get_comments_for_task get_page get_skill get_task_tree get_tasks get_task_share get_user_context get_view hello list_features inbox_list list_agents list_connections list_custom_fields list_labels list_pages list_project_members list_projects list_skills list_tasks list_views list_board_github_repos next_tasks rag_retrieval search_help_docs search_pages search_tasks task_context'.split(' ').map((name) => [`hypertask_${name}`, READ_ONLY]),
  ...'request_board_access report_feedback attach_files create_agent create_board create_label create_page create_skill create_task create_view mint_token move_task_to_inbox share_task time'.split(' ').map((name) => [`hypertask_${name}`, ADDITIVE]),
  ...'add_comment_to_task agent_webhook archive_task assign_user board_config decision_request delete_agent delete_comment delete_task delete_skill delete_view draft import_skills inbox_archive inbox_unarchive link_tasks move_task_between_boards page_history pause_timer project_admin rename_board report resume_timer revoke_agent revoke_token section set_board_github_repos set_custom_field_value set_task_waiting_on follow_task switch_view task_description_history update_comment update_page update_profile update_skill update_task update_view'.split(' ').map((name) => [`hypertask_${name}`, DESTRUCTIVE]),
  ['hypertask_archive_agent', { ...DESTRUCTIVE, idempotentHint: true }],
])

export const TOOL_ANNOTATIONS: Readonly<Record<string, HonestAnnotations>> = {
  ...DISCOVERY_TOOL_ANNOTATIONS,
  ...Object.fromEntries(Object.entries(LEGACY_TOOL_ANNOTATIONS).map(([name, hints]) => [name, { ...hints, openWorldHint: OPEN_WORLD_TOOLS.has(name) }])),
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
    openWorldHint: OPEN_WORLD_TOOLS.has(toolName),
  }
}

export function annotationsForActions(actions: readonly { tool: string; read_only: boolean }[]): ToolAnnotations {
  const hints = actions.map((action) => {
    const hints = TOOL_ANNOTATIONS[action.tool]
    if (!hints) throw new Error(`Missing annotations for ${action.tool}`)
    return action.read_only ? READ_ONLY : {
      ...hints,
      readOnlyHint: false,
      destructiveHint: hints.readOnlyHint || hints.destructiveHint !== false,
    }
  })
  return {
    readOnlyHint: hints.every((hint) => hint.readOnlyHint),
    destructiveHint: hints.some((hint) => hint.destructiveHint),
    idempotentHint: hints.every((hint) => hint.idempotentHint),
    openWorldHint: hints.some((hint) => hint.openWorldHint),
  }
}

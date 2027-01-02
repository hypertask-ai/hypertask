import type { PortableTool } from './stateless-http'
import { summaryForToolName } from './config/tool-summaries'
import { firstSentence, jsonSchemaFor } from './deferred-tools'
import { CONSOLIDATED_TOOL_DESCRIPTIONS } from './config/consolidated-descriptions'
import { CODE_OUTPUTS } from './code-output-keys'
import {
  BARE_PRIORITY, DELETE_ATTACHMENT, DELETE_COMMENT, DELETE_LABEL, DELETE_TEAM, IMPORT_FROM_VENDOR, MERGE_PULL_REQUEST, REACTION, RECURRING_TICKET,
  TRANSFER_BOARD, UNARCHIVE_BOARD, UNDO_TICKET_DELETE, WAITING_ON_ME, WAITING_ON_ME_INTENT,
} from './search-phrases'

export const CODE_SEARCH_MAX_BYTES = 7600

type SchemaNode = {
  title?: string
  description?: string
  type?: string | string[]
  format?: string
  const?: unknown
  enum?: unknown[]
  items?: SchemaNode
  properties?: Record<string, SchemaNode>
  required?: string[]
  anyOf?: SchemaNode[]
  oneOf?: SchemaNode[]
  allOf?: SchemaNode[]
}

type FieldSummary = {
  description?: string
  required?: string[]
  requiredOneOf?: string[]
  fields: Record<string, string>
}

export type CodeSearchTool = {
  name: string
  description: string
  matchedActions: string[]
  inputSchema: { type: 'object'; required?: string[] } & Partial<FieldSummary>
  inputFields?: Record<string, FieldSummary>
  resultRows?: Record<string, string>
  rowKeys?: readonly string[]
  callSignature?: string
}

export type CodeSearchPayload = { tools: CodeSearchTool[]; guidance?: string }

export type SearchableTool = Pick<PortableTool, 'name' | 'description' | 'inputSchema'> & Partial<Pick<PortableTool, 'parameters'>>

export const READ_ACTIONS: ReadonlySet<string> = new Set(
  (CONSOLIDATED_TOOL_DESCRIPTIONS as { name: string; actions: Record<string, { read_only: boolean }> }[]).flatMap(({ name, actions }) =>
    Object.keys(actions).filter((action) => actions[action].read_only === true).map((action) => `${name} ${action}`)),
)

type RankedTool = {
  tool: SearchableTool
  schema: SchemaNode
  actions: Map<string, SchemaNode>
  matchedActions: string[]
  score: number
}

const WEIGHTS = { toolName: 100, contextToolName: 50, actionName: 40, actionKeyword: 30, distinctiveAction: 50, contextDistinctiveAction: 25, parameter: 20, parameterDescription: 6, description: 15, unmatchedToolName: -20 }
const CONTEXT_START = /\b(?:to|for|of|in|on|with|from|by|at|about|into|onto|against|until|when|whenever|while|once)\b/i
const DESTRUCTIVE_VERB = String.raw`(?:delet(?:e|ed|ing|ion)|remov(?:e|ed|ing|al)|archiv(?:e|ed|ing)|trash(?:ed|ing)?|purg(?:e|ed|ing)|destroy(?:ed|ing)?|revok(?:e|ed|ing)|cancel(?:l?ed|l?ing)?|unlink(?:ed|ing)?|unassign(?:ed|ing)?|discard(?:ed|ing)?|eras(?:e|ed|ing)|drop(?:ped|ping)?|clos(?:e|ed|ing)|withdraw(?:ing)?|get(?:ting)?\s+rid\s+of|throw(?:ing)?\s+away|shut(?:ting)?\s+down)\b`
const NEGATED_DESTRUCTION = new RegExp(
  String.raw`\b(?:(?:do|does|did|should|must|would)n['’]?t|(?<!\bcan\s+)not|never|without|avoid|instead\s+of|rather\s+than)\s+(?:(?:to|ever|be|want|need|try|going|let|you|anyone|actually|accidentally)\s+)*${DESTRUCTIVE_VERB}(?:(?:\s*,\s*${DESTRUCTIVE_VERB})*\s*,?\s*(?:or|nor|and)\s+${DESTRUCTIVE_VERB})?(?:\s+any(?:thing)?\b)?`,
  'gi'
)
const UNDONE_DESTRUCTION = new RegExp(String.raw`\b(?:undo|reverse|revert)\s+(?:(?:a|an|the|this|that|my|our|last)\s+)*${DESTRUCTIVE_VERB}(?:\s+of\b)?`, 'gi')
const RESTORE_DELETED_TICKET = /\b(?:restor(?:e|ing)|recover(?:ing)?|retriev(?:e|ing)|(?:bring|get)(?:ting|ing)?\s+back)\s+(?:(?:a|an|the|this|that|my|our)\s+)?(?:(?:recently|accidentally)\s+)?(?:deleted|trashed)\s+(?:ticket|card|task|issue)s?\b|\b(?:restor(?:e|ing)|recover(?:ing)?)\s+(?:(?:a|an|the|this|that|my|our)\s+)?(?:ticket|card|task|issue)s?\s+from\s+(?:the\s+)?trash\b/i
const PHRASE_INTENTS: ReadonlyArray<readonly [RegExp, string]> = [
  [/\bto-do/gi, 'todo'],
  [UNARCHIVE_BOARD, 'archive board'],
  [WAITING_ON_ME, WAITING_ON_ME_INTENT],
  [/^\s*(?:please\s+)?(?:mark|flag|put|set(?!\s+up)|this|it|blocked)\b(?!.*\b(?:no\s+longer|not|isn['’]?t|remove|clear|unlink|chats?|columns?|sections?|lanes?)\b).*\b(?:waiting|blocked)\s+(?:on|for)\b.*$/i, 'update ticket waiting'],
  [/\bblocked\s+on\b/gi, 'waiting'],
  [/\b(?:my|a|new)\s+pats?\b/gi, 'api token'],
  [/^(?!.*\b(?:create|write|make|add|edit|update|onboarding|ticket|card|task|issue|page|comment)s?\b).*\b(?:get(?:ting)?\s+started|tutorials?|user\s+guides?|how[\s-]to\s+guides?|how\s+to\s+use\s+hypertask)\b.*$/i, 'search help'],
  [/^\s*(?:help|guides?|documentation)[\s.?!]*$/i, 'search help'],
  [/\b(?:my|our)\s+(?:display|full|user)\s*name\b/gi, 'my profile name'],
  [/\b(?:my|our)\s+(?:avatar|profile\s+(?:picture|image))\b/gi, 'my profile photo'],
  [/^.*\bon\s+my\s+plate\b.*$/i, 'list tickets'],
  [BARE_PRIORITY, 'update ticket priority'],
  [/\b(?:split|break)(?:ing)?\b(?=.*\b(?:sub-?tasks?|child\s+(?:ticket|card|task|issue)s?)\b)/gi, 'create'],
  [/^\s*(?:(?:read|open|show|see|search|find|look|check)\b(?!.*\b(?:ticket|card|task|issue)s?\b).*)?\bhelp\s+(?:docs?|documentation|guides?|articles?|cent(?:er|re))\b/i, 'search help'],
  [/\bsign(?:ing)?[\s-]?off\s+on\b/gi, 'approve'],
  [/\bsign[\s-]?off\b/gi, 'approval'],
  [/^\s*(?:who\s+am\s+i\b|(?:which|what)\s+(?:account|user)\s+am\s+i\b).*$/i, 'whoami'],
  [/\bhow\s+(?:many\s+(?:hours|minutes)|much\s+time|long)\b(?=.*\b(?:log|logged|track|tracked|record|recorded)\b).*$/i, 'report time'],
  [/\b(?:(?:undo|reverse|revert)\s+(?:(?:a|the|this|that|my|our|last)\s+)*(?:delet(?:e|ing|ion)|trash(?:ing)?|remov(?:e|ing|al))(?:\s+of)?|undelete|untrash)(?:\s+(?:(?:a|an|the|this|that|my|our)\s+)?(?:ticket|card|task|issue)s?\b|[\s.!?]*$)/gi, 'update ticket status'],
  [UNDONE_DESTRUCTION, 'restore'],
  [/^\s*(?:which|what|show|list|see|find)\b(?=.*\b(?:ticket|card|task|issue)s?\b)(?=.*\b(?:unassigned|unowned|not\s+assigned|(?:no|without|missing)\s+(?:(?:a|an|any)\s+)?(?:owner|assignee)s?)\b).*$/i, 'list tickets'],
  [/\b(?:(?:turn|switch)(?:ing)?\s+off|disabl(?:e|ing)|deactivat(?:e|ing)|paus(?:e|ing))\b(?=.*\bwebhooks?\b)|\b(?:turn|switch)\b(?=.*\bwebhooks?\s+off\b)/gi, 'configure'],
  [/\bburn[\s-]?(?:down|up)\b(?:\s+chart)?/gi, 'report velocity'],
  [/\bstory\s+points?\b/gi, 'estimate'],
  [/^\s*(?:mention\s+(?:\S+\s+){1,3}?|tag\s+(?:someone|somebody|(?:a|my)\s+(?:teammate|colleague))\s+)(?=(?:on|in)\b.*\b(?:ticket|card|task|issue|comment)s?\b)/i, 'add comment '],
  [/\b(?:stop|quit)\s+(?:being|getting)\s+assigned\b/gi, 'unassign'],
  [/\b(?:(?:stop|quit)\s+(?:following|watching)|unfollow(?:ing)?)\b/gi, 'follow'],
  [/\b(?:bring|get)\s+back\s+(?:(?:a|an|the|this|that|my|our)\s+)?archived\s+(page|doc|document)s?\b|\b(?:unarchive|restore)\s+(?:(?:a|an|the|this|that|my|our)\s+)?(?:archived\s+)?(?:page|doc|document)s?\b/gi, 'restore page'],
  [/\b(?:add|put|apply|attach|set)\s+(?:(?:a|an|the|this|that|another|new)\s+)*(?:\w+\s+)?(?:tag|label)s?\s+(?:to|on|onto)\b(?=(?:\s+\w+){0,3}?\s+(?:ticket|card|task|issue)s?\b)/gi, 'update'],
  [/\b(?:dropdown|drop-down|select|number|text)\s+fields?\b/gi, 'custom field'],
  [/\b(?:close|delete|remove|get\s+rid\s+of|trash)\s+((?:(?:a|an|the|this|that|my|our|old|unused|empty|finished|entire|whole)\s+)*(?:board|project)s?)\b(?!\s+(?!(?:we|i|that|which|please|now|because|and)\b)\w)/gi, 'archive $1'],
  [/\b(?:remove|take|pull|drop)\s+(?:myself|me|us|him|her|them|someone|somebody|(?:(?:a|an|the|this|that|my|our)\s+)?(?:person|people|teammate|colleague|member|user|assignee|owner|agent|bot|assistant))\s+(?:from|off)\b(?=(?:\s+\w+){0,3}?\s+(?:ticket|card|task|issue)s?\b)/gi, 'assign unassign'],
  [/\b(?:shut(?:ting)?\s+down|clos(?:e|ing)\s+down|wind(?:ing)?\s+down|retir(?:e|ing)|decommission)\b(?=(?:\s+(?!(?:ticket|card|task|issue)s?\b)\w+){0,3}?\s+(?:board|project)s?\b)/gi, 'archive'],
  [/\b(?:shut|close|wind)((?:\s+(?!(?:ticket|card|task|issue)s?\b)\w+){0,3}?\s+(?:board|project)s?)\s+down\b/gi, 'archive$1'],
  [/^\s*(?:(?:which|what|list|show|see|find)\b(?=.*\b(?:ticket|card|task|issue)s?\b)|what(?:['’]?s|\s+is)\b)(?!.*\bchats?\b).*\b(?:stuck|waiting)\b.*$/i, 'list tickets'],
  [/^(?!\s*(?:which|what|who|how|why|list|show|see|find|is|are|do|does)\b)(?!.*\b(?:no longer|not blocked|isn['’]?t|unlink|remove|delete|clear)\b)(.*?)\b(?:(?:can['’]?t|cannot|can not)\s+(?:be\s+)?(?:start|begin)(?:ed)?\s+until|(?:is\s+)?blocked\s+by|depends?\s+on)\b/i, '$1link relate blocker'],
  [/(?:\b(?:read|see|show|open|view)(?:\s+(?!chats?\b)\w+){0,3}?\s+(?:discussion|conversation|thread|comment)s?|\bwhat\s+(?:people|everyone|they|others|the\s+team)\s+(?:said|say|wrote))\b(?!.*\bchats?\b)/gi, 'list comments'],
  [/\b(?:put|putting|tuck|file)\b(.{0,60}?)\baway\b/gi, 'archive $1'],
  [/\barchive\b((?:\s+\w+){0,3}?)\s+(?:finished|done|completed?|closed)\b/gi, 'archive$1'],
  [/\bhand(?:ing)?\b(.{0,60}?)\b(?:over|off)\b/gi, 'assign $1'],
  [/\b(?:roll|go|change)\b(.{0,60}?)\bback\b/gi, 'restore $1'],
  [/\b(?:reply|respond)\b(?=.{0,30}\b(?:on|to)\b.{0,30}\b(?:ticket|card|task|comment)\b)/gi, 'comment reply'],
  [/^\s*(?:answer|reply|respond)\b(?=.*\b(?:who|that)\s+(?:messaged|wrote|pinged)\b|.*\bin\s+(?:the\s+)?chat\b)(?!.*\b(?:ticket|card|task|issue|comment)s?\b).*$/i, 'reply in chat'],
  [/\bre(?:send|deliver|try)\b/gi, 'replay'],
  [/\b(?:catch|bring|get)\s+(?:me|us)\s+up\b(?:\s+to\s+(?:speed|date)\b)?/gi, 'missed'],
  [/\b(?:make|mark|set|flag)\s+(?:(?:(?:a|an|the|this|that|these|those|my|our)\s+)?(?:(?:ticket|card|task|issue)s?|[a-z]\w*-\d+)|this|that|it)\s+(?:as\s+|to\s+)?(?:(?:more|very)\s+)?(?:urgent|critical|important|p[0-4]|(?:top|high|low)\s+priority)\b/gi, 'update ticket priority'],
  [/\b(?:remove|delete|break|clear|cut|drop)\s+(?:(?:a|an|the|this|that)\s+)?(?:link|relation|relationship|connection|dependency)\s+between\b(?=.*\b(?:ticket|card|task|issue)s?\b)/gi, 'unlink'],
  [/\b(?:save|store|keep)\s+(?:(?:a|an|the|this|that|my|our)\s+)?(?:(?:comment|reply|note|message|description)\s+)?(?:as\s+(?:a\s+)?)?draft\b(?!\s+report)(?:\s+for\s+later\b)?/gi, 'create draft'],
  [/\b(?:post|publish|send)\s+(?:(?:a|the|this|that|my|our)\s+)?(?:(?:saved|comment|reply)\s+)*draft\b(?!\s+report)/gi, 'publish draft'],
  [/\b(?:withdraw|retract|cancel|take\s+back)\s+(?:(?:a|an|the|this|that|my|our)\s+)?(?:question|decision|approval\s+request|request\s+for\s+approval)s?\b.*$/i, 'cancel decision'],
  [/^\s*(?:show|list|see|view|what(?:['’]?s|\s+is))\b(?!.*\b(?:column|section|comment|chat|page|doc|report|view)s?\b).*\bbacklog\b.*$/i, 'list tickets'],
  [/^\s*(?:what|which|show|list|see)\b(?=.*\b(?:ticket|card|task|issue)s?\b)(?!.*\b(?:page|doc|document|comment|file|repo|repository|repositories)s?\b).*\blinked\s+(?:to|with)\b.*$/i, 'list ticket links'],
  [/\b(?:record|enter|register)\s+(?=(?:[\w.]+\s+){1,3}?(?:hour|minute|min)s?\b)/gi, 'log '],
  [/^\s*(?:(?:how|what|where|which|show|list|see|are\s+there)\b(?!.*\b(?:ticket|card|task|issue)s?\b).*)?\bkeyboard\s+shortcuts?\b.*$|^\s*how\s+(?:do|can)\s+(?:i|we|you)\s+use\s+hypertask\W*$/i, 'search help'],
]
const DETACH_FROM_TICKET = /\b(?:remove|take|pull|drop|delete|detach|erase|clear)\b(?:(?!\b(?:ticket|card|task|issue)s?\b).)*?\b(?:from|off)\b(?:\s+\w+){0,3}?\s+(?:ticket|card|task|issue)s?\b/i
const DETACH_ACTIONS = ['assign', 'update', 'unlink']
const DESTRUCTIVE_ACTIONS = new Set(['delete', 'remove', 'archive', 'revoke', 'cancel', 'destroy', 'purge', 'trash', 'unlink'])
const DESTRUCTIVE_INTENT = new Set([...DESTRUCTIVE_ACTIONS, 'withdraw', 'unassign', 'drop', 'close', 'shut'])
const MAX_TYPE_DEPTH = 2
const MAX_ENUM_VALUES = 12
const NUMBER_CODES = /\d=[\w ]+(?:[,;] \d=[\w ]+)+/
const OMISSION_GUIDANCE = 'Shortened to fit. Search a tool name plus an action, for example "hypertask_tasks create", to get every input field of that action.'

export const NO_MATCH_GUIDANCE = 'No tools matched query. No Hypertask tool matches that request. Describe the action in plain English, for example "list tasks" or "add a comment".'
const WAITING_ON_ME_GUIDANCE = 'Pass input { waiting_on: "me" }; the tickets come back in data.blockers[].'
const RESTORE_DELETED_TICKET_GUIDANCE = 'No tool restores a deleted ticket. A person can restore it from Trash in the app within 30 days. hypertask_tasks restore only brings back an earlier description version.'
const DELETE_ATTACHMENT_GUIDANCE = 'No tool deletes an attachment; hypertask_attachments only adds files. Ask a person to remove the file in the app. Never delete the ticket or comment to remove a file.'
const UNARCHIVE_BOARD_GUIDANCE = 'Pass input { project_id, status: "Normal" } to bring an archived board back.'
const DECISIVE_SCORE_RATIO = 2

const ASKING = String.raw`^\s*(?:(?:please|how\s+(?:do|can)\s+(?:i|we)|(?:can|could|would)\s+(?:i|we|you)|i\s+(?:want|need)\s+to|help\s+me)\s+)*`
const NOT_ABOUT_A_RECORD = String.raw`(?!.*\b(?:ticket|(?<!credit\s)card|task|issue|board|project|page|doc|document|comment|label|tag|column|section|webhook|event|view|report|decision|draft|chat|skill|file|attachment|template|token|reminder|notification)s?\b)`
const VENDOR = String.raw`(?:slack|jira|linear|gitlab|notion|asana|trello|zapier|discord|microsoft\s+teams)`
const API_TOKEN_REQUEST = new RegExp([
  String.raw`^(?!.*\b(?:webhook|hook|ticket|card|task|issue|comment|page|doc|document|report|agent|bot)s?\b).*\b(?:(?:api|personal|access|auth|bearer|mcp)\s+(?:access\s+)?(?:token|key)s?|(?:my|a|new)\s+(?:token|pat)s?)\b`,
  String.raw`^(?!.*\b(?:webhook|hook|ticket|card|task|issue|comment|page|doc|document|report)s?\b).*\b(?:rotat|regenerat|renew|revok|reset|refresh)(?:e|ing)?\s+(?:(?:a|an|all|the|this|that|my|our|new)\s+)*(?:(?:(?:api|personal|access|auth|bearer|mcp|agent|bot)(?:['’]?s)?\s+)+(?:token|key)|token|pat)s?\b`,
].join('|'), 'i')
const READ_REQUEST = new RegExp(String.raw`${ASKING}(?:show|list|find|view|fetch|display|which|what|get(?!\s+(?:notified|pinged|alerted|sign\w*|approv\w*|rid|back|me\s+(?:off|out))\b))\b(?!.*\b(?:how|set|make|change|update|mark|edit|move|add|create|delete|remove|rename|assign|share|public|save|send|publish|invite|archive|restore|configure|cancel|revoke|follow|link|pin|start|stop|log)\b)`, 'i')
const DELETE_ATTACHMENT_REQUEST = new RegExp(`${ASKING}${DELETE_ATTACHMENT}`, 'i')
const DELETED_RECORD_TOOLS: ReadonlyArray<readonly [asks: RegExp, tool: string]> = [
  [DELETE_ATTACHMENT_REQUEST, 'hypertask_attachments'],
  [new RegExp(`${ASKING}${DELETE_COMMENT}`, 'i'), 'hypertask_comments'],
]
type ActionRef = readonly [tool: string, action: string]
const UNSUPPORTED_REQUESTS: ReadonlyArray<readonly [asks: RegExp, reason: string, unlessOffered?: ActionRef]> = [
  [RESTORE_DELETED_TICKET, RESTORE_DELETED_TICKET_GUIDANCE],
  [
    new RegExp(`${ASKING}${REACTION}`, 'i'),
    'No tool adds or removes emoji reactions. Use `hypertask comment react` or `hypertask comment unreact` in the CLI, or react in the app. Never delete the comment to remove a reaction.',
  ],
  [
    new RegExp(`${ASKING}${DELETE_TEAM}`, 'i'),
    'No tool deletes a team. Ask a person who owns it.',
  ],
  [
    new RegExp(`${ASKING}${TRANSFER_BOARD}`, 'i'),
    'No tool transfers ownership of a board or team. Ask its current owner.',
  ],
  [
    new RegExp(`${ASKING}${DELETE_LABEL}`, 'i'),
    'No tool deletes a label. A person can delete it in the app. To take a label off a ticket, use hypertask_tasks update.',
  ],
  [
    new RegExp(String.raw`${ASKING}(?:(?:change|update|upgrade|downgrade|cancel|manage|switch|edit|view|see|show|check|get|find|list|download|pay|renew|stop|make|add|remove)\s+)?(?:(?:me|my|our|the|a|an|this|that|all|current|next|latest|last|past|monthly|annual|yearly|team|workspace|company|account|hypertask)\s+)*(?:billing|subscriptions?|invoices?|payments?|credit\s+cards?)\b${NOT_ABOUT_A_RECORD}|^${NOT_ABOUT_A_RECORD}.*\bcredit\s+cards?\b`, 'i'),
    'No tool reads or changes billing, plans, invoices or payments. A person can manage them in the app under Settings, Billing.',
  ],
  [
    new RegExp(String.raw`${ASKING}(?:send\s+(?:(?:a|an|the|this|that|my|our|new)\s+)*(?:(?:customer|client)s?\s+(?:an?\s+)?)?e-?mails?|e-?mail\s+(?:(?:a|an|the|my|our|this|that|all)\s+)*(?:customer|client|user|lead|contact|teammate|colleague|someone|somebody|people|person)s?)\b(?!.*\b(?:when|whenever|every\s+time|invit\w*|notifications?|alerts?|digest)\b)`, 'i'),
    'No tool sends email. To write to people on a board, add a comment to the ticket with hypertask_comments add.',
  ],
  [
    new RegExp(String.raw`${ASKING}(?:(?:send|post|write)\s+(?:(?:a|an|the|this|that|my|our|new)\s+)*(?:slack\s+(?:message|dm|notification)s?|(?:message|dm|note|update|notification)s?\s+(?:to|in|on|into)\s+(?:(?:a|the|my|our)\s+)*slack)|(?:message|dm|ping|notify)\s+(?:(?:a|the|my|our|someone|people)\s+(?:(?:in|on)\s+)?)*slack)\b(?!.*\b(?:when|whenever|every\s+time)\b)`, 'i'),
    'No tool sends Slack messages. To write to people on a board, add a comment to the ticket with hypertask_comments add.',
  ],
  [
    new RegExp(String.raw`${ASKING}(?:export\b.*\b(?:csv|excel|xlsx|spreadsheet|pdf)|download\b.*\b(?:as|to|into)\s+(?:an?\s+)?(?:csv|excel|xlsx|spreadsheet|pdf)|(?:csv|pdf)\s+export)\b`, 'i'),
    'No tool exports to CSV, a spreadsheet or PDF. Read the rows with hypertask_tasks list and build the file from them.',
  ],
  [
    new RegExp(String.raw`${ASKING}(?:delete|close|erase|deactivate|cancel|remove)\s+(?:(?:my|our|this|the|entire|whole|own|user|hypertask)\s+)*accounts?\b${NOT_ABOUT_A_RECORD}`, 'i'),
    'No tool deletes an account. A person can delete their own in the app under Settings, General.',
  ],
  [API_TOKEN_REQUEST, 'API token management is not available to this caller. Ask a person who manages the account.', ['hypertask_tokens', 'mint']],
  [
    new RegExp(String.raw`${ASKING}(?:i\s+)?(?:request|need|get|gain|ask\s+(?:\w+\s+)?for)\s+(?:(?:me|my|some|board|project|to)\s+)*access\b(?!\s+(?:tokens?|keys?|requests?)\b)`, 'i'),
    'No tool requests access for this caller. Ask a member of that board to invite you.',
    ['hypertask_agents', 'request_board_access'],
  ],
  [
    new RegExp(String.raw`${ASKING}(?:change|update|edit|set|rename|replace|upload)\s+(?:(?:my|our|a|the|new)\s+)*(?:(?:display|full|user)\s*name|profile(?:\s+(?:name|photo|picture|image))?|avatar)\b${NOT_ABOUT_A_RECORD}`, 'i'),
    'This caller cannot change a profile. A person can change their own name and photo in the app under Settings.',
    ['hypertask_user_context', 'profile'],
  ],
  [
    new RegExp(String.raw`${ASKING}(?:change|update|edit|set|reset)\s+(?:(?:my|our|the|account|login|sign-in)\s+)*(?:password|e-?mail(?:\s+address)?)\b${NOT_ABOUT_A_RECORD}`, 'i'),
    'No tool changes a password or sign-in email. A person can manage their own account in the app under Settings.',
  ],
  [
    new RegExp(String.raw`${ASKING}(?:(?:set\s*up|add|create|connect|enable|configure|install|build|use)\s+)?(?:(?:a|an|the|my|our|new)\s+)*(?:(?:${VENDOR}|github)\s+(?:integration|connector|sync)s?|zapier)\b|${ASKING}(?:connect|integrate|sync)\s+(?:(?:hypertask|my|our|this|the|a|board|project|workspace|it|to|with)\s+)*${VENDOR}\b|${ASKING}${IMPORT_FROM_VENDOR}${VENDOR}\b`, 'i'),
    'No tool sets up third-party integrations such as Slack, Jira, Linear, GitHub or Zapier. A webhook can send board events to a URL you run.',
  ],
  [
    new RegExp(String.raw`${ASKING}(?:(?:turn\s+(?:on|off)|switch\s+to|enable|disable|activate|use|set|change|toggle|increase|decrease)\s+)?(?:(?:the|my|a|to|app|ui|hypertask|colou?r)\s+)*(?:(?:dark|light)\s+(?:mode|theme)|themes?|font\s+size)\b${NOT_ABOUT_A_RECORD}`, 'i'),
    'No tool changes the theme, dark mode or font size. A person can change how the app looks in the app itself.',
  ],
  [
    new RegExp(String.raw`${ASKING}translat(?:e|ion)\b`, 'i'),
    'No tool translates text. Read it with hypertask_tasks get, translate it yourself, then save it with hypertask_tasks update.',
  ],
  [
    new RegExp(`${ASKING}${MERGE_PULL_REQUEST}`, 'i'),
    'No tool merges pull requests. Merge it on GitHub.',
  ],
  [
    new RegExp(`${ASKING}${RECURRING_TICKET}`, 'i'),
    'No tool makes a ticket repeat. A person can set a ticket to repeat in the app.',
  ],
  [
    new RegExp(String.raw`${ASKING}(?:merge|combine)\s+(?:[\w-]+\s+){0,4}?(?:ticket|card|task|issue)s?\b`, 'i'),
    'No tool merges tickets. Relate them with hypertask_tasks link instead.',
  ],
  [
    new RegExp(String.raw`^${NOT_ABOUT_A_RECORD}.*\b(?:2fa|two[\s-]factor)\b`, 'i'),
    'No tool changes two-factor sign-in.',
  ],
  [
    new RegExp(String.raw`${ASKING}(?:(?:create|add|make|schedule|book|set\s*up|new|update|edit|move|cancel|delete|show|list|see|view|get)\s+)?(?:(?:a|an|the|my|our|new)\s+)*calendar\s+events?\b(?!.*\b(?:ticket|card|task|issue|webhook)s?\b)`, 'i'),
    'No tool reads or changes calendar events. Set a due date on a ticket with hypertask_tasks update instead.',
  ],
  [
    new RegExp(String.raw`${ASKING}(?:start|begin|create|add|plan|end|finish|complete|close)\s+(?:(?:a|an|the|this|our|my|new|next|current)\s+)*sprints?\b${NOT_ABOUT_A_RECORD}`, 'i'),
    'No tool starts or ends a sprint. Group its tickets in a column or under a label instead.',
  ],
]

const STOP_WORDS = new Set(
  'a an the to for of in on onto over my me i we you us our they them and or with from by at as about into against until when whenever while once is are was were be been has have had it its one this that these those how do did does can could should will need want would like so just something please all any every everything manage hypertask'.split(' ')
)

const GENERIC_WORDS = new Set(['create', 'update', 'delete', 'list', 'get', 'tell', 'send', 'call', 'order', 'today', 'before', 'after', 'since', 'not'])

const SYNONYMS: Record<string, string> = {
  task: 'ticket issue card todo',
  due: 'deadline',
  project: 'board',
  section: 'column stage lane',
  comment: 'note message remark',
  label: 'tag category',
  time: 'timer hour timesheet',
  inbox: 'notification alert',
  member: 'people person teammate colleague someone',
  page: 'doc document documentation wiki guide runbook',
  webhook: 'hook callback',
  agent: 'bot assistant',
  filter: 'filtered filtering',
  miss: 'missed missing',
  notify: 'ping',
  event: 'activity happen',
  attachment: 'attach screenshot image picture photo file pdf upload',
  blocker: 'blocked blocking dependency',
  create: 'add new make post write save jot fresh',
  update: 'edit change modify set fix correct adjust',
  delete: 'remove trash throw discard erase rid drop',
  token: 'key credential',
  search: 'find lookup',
  list: 'show display see what which',
  get: 'read fetch export download',
}

const CANONICAL_WORDS = new Map(
  Object.entries(SYNONYMS).flatMap(([canonical, words]) => words.split(' ').map((word) => [word, canonical] as const))
)

const ACTION_KEYWORDS: Record<string, Record<string, string>> = {
  hypertask_tasks: {
    list: 'overdue due filter queue plate assigned',
    get: 'detail who assigned assignee',
    create: 'duplicate copy clone subtask split breakdown',
    next: 'work tackle focus',
    update: 'priority due schedule reschedule title description status label estimate size rename name complete close reopen done finish finished',
    move: 'section transfer shift drag push',
    tree: 'subtask child parent',
    link: 'blocker relation relate related connect',
    links: 'list blocker relation',
    unlink: 'delete blocker relation',
    versions: 'history older previous earlier description change',
    restore: 'version previous undo revert recover bring back rollback last description change',
    assign: 'assignee unassign owner member reassign give delegate handoff handover pass responsible',
    follow: 'remind reminder star watch subscribe posted notify',
    waiting_on: 'update wait stuck',
    share: 'public url link',
    archive: 'hide tuck',
  },
  hypertask_comments: { add: 'reply leave respond', list: 'say said discussion conversation', pin: 'top stick', star: 'bookmark favorite' },
  hypertask_sections: { update: 'rename name reorder', list: 'stage' },
  hypertask_projects: {
    rename: 'name update',
    members: 'list user who',
    invite_member: 'create user share access permission agent let join',
    manifest: 'structure',
    playbook: 'rule guideline',
    github_repos: 'list repository',
    set_github_repos: 'repository',
  },
  hypertask_inbox: { list: 'get unread miss overnight yesterday today happened since recent lately gone', archive: 'clear dismiss', unarchive: 'restore bring back undo', move_task: 'send' },
  hypertask_decisions: { answer: 'approve reject choose respond', create: 'ask approval question' },
  hypertask_skills: { import: 'install' },
  hypertask_webhooks: { get: 'list', configure: 'create update setup endpoint server backend api http url event subscribe subscription notify call trigger fire send app service tell', replay: 'retry redeliver failed delivery' },
  hypertask_attachments: { attach: 'create' },
  hypertask_agents: { presence: 'list active online who' },
  hypertask_user_context: {
    get: 'account whoami',
    profile: 'update name photo',
    connections: 'list account oauth',
    features: 'list flag',
  },
  hypertask_pages: { search: 'look onboarding', versions: 'history list', restore: 'version previous undo revert' },
  hypertask_reports: { velocity: 'speed metric fast pace throughput shipping' },
  hypertask_search: { help: 'article', semantic: 'rag', related: 'similar duplicate' },
  hypertask_time: { start: 'track begin', stop: 'finish end', pause: 'break hold', resume: 'continue carry back', log: 'track minute create', report: 'summary total long work spent spend', running: 'list active current ticking' },
  hypertask_tokens: { mint: 'create rotate regenerate' },
  hypertask_drafts: { publish: 'saved send' },
  hypertask_views: { create: 'filter later keep remember preset', update: 'filter' },
  hypertask_report_feedback: { report: 'bug create broken problem fail' },
}

const TOOL_KEYWORDS: Record<string, string> = {
  hypertask_chat_inbox: 'who answer reply unanswered waiting pending sidebar get list unread',
  hypertask_chat_reply: 'answer respond send sidebar',
}

function singular(word: string): string {
  if (word.length <= 3 || /(?:ss|us|is)$/.test(word)) return word
  if (word.endsWith('ies')) return `${word.slice(0, -3)}y`
  if (/(?:ch|sh|x|ss)es$/.test(word)) return word.slice(0, -2)
  return word.endsWith('s') ? word.slice(0, -1) : word
}

function searchTokens(text: string): Set<string> {
  const words = text.replace(/([a-z0-9])([A-Z])/g, '$1 $2').toLowerCase().match(/[a-z0-9]+/g) ?? []
  return new Set(
    words
      .filter((word) => !STOP_WORDS.has(word))
      .map(singular)
      .map((word) => CANONICAL_WORDS.get(word) ?? word)
  )
}

type ToolIndex = { tool: SearchableTool; name: Set<string>; schema: SchemaNode; actions: Map<string, ActionIndex>; whole?: ActionIndex; description: Set<string>; tokens: Set<string> }
type ActionIndex = { schema: SchemaNode; name: Set<string>; keywords: Set<string>; parameters: Set<string>; parameterDescriptions: Set<string> }

function actionSchemas(schema: SchemaNode): Map<string, SchemaNode> {
  const actions = new Map<string, SchemaNode>()
  for (const variant of schema.properties?.input?.anyOf ?? []) {
    if (variant.title) actions.set(variant.title, variant)
  }
  for (const variant of schema.oneOf ?? []) {
    const action = variant.properties?.action?.const
    if (typeof action === 'string') actions.set(action, variant.properties?.input ?? {})
  }
  return actions
}

function indexFields(name: string, keywords: string, schema: SchemaNode): ActionIndex {
  const properties = Object.entries(schema.properties ?? {})
  return {
    schema,
    name: searchTokens(name),
    keywords: searchTokens(keywords),
    parameters: searchTokens(properties.map(([key]) => key).join(' ')),
    parameterDescriptions: searchTokens(properties.map(([, node]) => node.description ?? '').join(' ')),
  }
}

function indexTool(tool: SearchableTool): ToolIndex {
  const schema = (tool.inputSchema ?? (tool.parameters ? jsonSchemaFor(tool.parameters) : {})) as SchemaNode
  const actions = new Map([...actionSchemas(schema)].map(([action, input]) =>
    [action, indexFields(action, ACTION_KEYWORDS[tool.name]?.[action] ?? '', input)] as const))
  const whole = actions.size ? undefined : indexFields('', TOOL_KEYWORDS[tool.name] ?? '', schema)
  const description = searchTokens(tool.description.split('\nDo not use when:', 1)[0] ?? '')
  const tokens = new Set([...description, ...[...actions.values()].flatMap(({ parameters, parameterDescriptions }) => [...parameters, ...parameterDescriptions])])
  return { tool, name: searchTokens(tool.name), schema, actions, ...(whole ? { whole } : {}), description, tokens }
}

function namesToken({ name, actions, whole }: ToolIndex, token: string): boolean {
  return name.has(token) || [...actions.values(), ...(whole ? [whole] : [])].some((action) => action.name.has(token) || action.keywords.has(token))
}

function takesField({ actions, whole }: ToolIndex, token: string): boolean {
  return [...actions.values(), ...(whole ? [whole] : [])].some(({ parameters }) => parameters.has(token))
}

function isOffTopic(tokens: readonly string[], indexes: readonly ToolIndex[]): boolean {
  const subjects = tokens.filter((token) => !GENERIC_WORDS.has(token))
  return subjects.length > 0 && !subjects.some((token) => Object.hasOwn(SYNONYMS, token) || indexes.some((index) => namesToken(index, token) || takesField(index, token)))
}

type Rarity = { action: Map<string, number>; text: Map<string, number> }

function rarityOf(tokens: readonly string[], indexes: readonly ToolIndex[], has: (index: ToolIndex, token: string) => boolean): Map<string, number> {
  return new Map(tokens.map((token) => [token, 1 / Math.max(1, indexes.filter((index) => has(index, token)).length)]))
}

function actionScore(index: ActionIndex, tokens: readonly string[], target: Set<string>, rarity: Rarity): number {
  return tokens.reduce((score, token) => {
    if (index.name.has(token) || index.keywords.has(token)) {
      const distinctive = target.has(token) ? WEIGHTS.distinctiveAction : WEIGHTS.contextDistinctiveAction
      return score + (index.name.has(token) ? WEIGHTS.actionName : WEIGHTS.actionKeyword) + distinctive * (rarity.action.get(token) ?? 0)
    }
    const weight = index.parameters.has(token) ? WEIGHTS.parameter : index.parameterDescriptions.has(token) ? WEIGHTS.parameterDescription : 0
    return score + weight * (rarity.text.get(token) ?? 0)
  }, 0)
}

function withoutUnaskedDestruction(matched: string[], actions: ReadonlyMap<string, ActionIndex>, tokens: readonly string[], qualifiers: readonly string[]): string[] {
  const [only] = matched.length === 1 ? matched : []
  const index = only === undefined ? undefined : actions.get(only)
  const narrowed = index !== undefined && qualifiers.some((token) => index.name.has(token) || index.keywords.has(token))
  if (narrowed || tokens.some((token) => DESTRUCTIVE_INTENT.has(token))) return matched
  const safeMatches = matched.filter((action) => !DESTRUCTIVE_ACTIONS.has(action))
  if (safeMatches.length) return safeMatches
  const safeActions = [...actions.keys()].filter((action) => !DESTRUCTIVE_ACTIONS.has(action))
  return safeActions.length ? safeActions : matched
}

function rankTool({ tool, name, schema, actions, whole, description }: ToolIndex, tokens: readonly string[], target: Set<string>, rarity: Rarity, reading: boolean): RankedTool {
  const named = tokens.filter((token) => name.has(token))
  const qualifiers = tokens.filter((token) => !name.has(token))
  const reads = reading ? [...actions].filter(([action]) => READ_ACTIONS.has(`${tool.name} ${action}`)) : []
  const scores = (reads.length ? reads : [...actions]).map(([action, index]) => ({ action, score: actionScore(index, qualifiers, target, rarity) }))
  const best = Math.max(0, whole ? actionScore(whole, qualifiers, target, rarity) : 0, ...scores.map(({ score }) => score))
  return {
    tool,
    schema,
    actions: new Map([...actions].map(([action, index]) => [action, index.schema])),
    matchedActions: withoutUnaskedDestruction(scores.filter(({ score }) => score === best).map(({ action }) => action), actions, tokens, qualifiers),
    score: named.reduce((score, token) => score + (target.has(token) ? WEIGHTS.toolName : WEIGHTS.contextToolName), 0)
      + (named.length ? (name.size - named.length) * WEIGHTS.unmatchedToolName : 0)
      + best
      + tokens.reduce((score, token) => score + (description.has(token) ? WEIGHTS.description * (rarity.text.get(token) ?? 0) : 0), 0),
  }
}

function withoutTicketDelete(ranked: RankedTool): RankedTool {
  if (ranked.tool.name !== 'hypertask_tasks' || !ranked.matchedActions.includes('delete')) return ranked
  return { ...ranked, matchedActions: DETACH_ACTIONS.filter((action) => ranked.actions.has(action)) }
}

function withoutWeakRunnersUp(ranked: RankedTool[]): RankedTool[] {
  const [top, second] = ranked
  return top && second && top.score > 0 && top.score >= second.score * DECISIVE_SCORE_RATIO ? [top] : ranked
}

export function isActionTool(name: string): boolean {
  return Object.hasOwn(ACTION_KEYWORDS, name)
}

function offersAction(tools: readonly SearchableTool[], [name, action]: ActionRef): boolean {
  return tools.some((tool) => tool.name === name && actionSchemas((tool.inputSchema ?? {}) as SchemaNode).has(action))
}

export function unsupportedRequestGuidance(query: string, tools: readonly SearchableTool[]): string | undefined {
  return UNSUPPORTED_REQUESTS.find(([asks, , unlessOffered]) => asks.test(query) && !(unlessOffered && offersAction(tools, unlessOffered)))?.[1]
}

export function rankTools(tools: readonly SearchableTool[], query: string, limit: number): RankedTool[] {
  const asked = query.replace(NEGATED_DESTRUCTION, ' ')
  const words = query.trim().toLowerCase().split(/\s+/)
  const named = tools.filter((tool) => words.includes(tool.name))
  const phrase = PHRASE_INTENTS.reduce((text, [pattern, intent]) => text.replace(pattern, intent), asked)
  const tokens = [...searchTokens(phrase)]
  if (!tokens.length && query.trim() && (asked !== query || !/[a-z0-9]/i.test(query))) return []
  const target = searchTokens(phrase.split(CONTEXT_START, 1)[0] ?? '')
  const owner = DELETED_RECORD_TOOLS.find(([asks]) => asks.test(asked))?.[1]
  const candidates = owner ? tools.filter(({ name }) => name === owner)
    : API_TOKEN_REQUEST.test(asked) ? tools.filter(({ name }) => name !== 'hypertask_webhooks') : tools
  const indexes = (named.length ? named : candidates).map(indexTool)
  if (!named.length && isOffTopic(tokens, indexes)) return []
  const reading = READ_REQUEST.test(asked)
  const rarity = {
    action: rarityOf(tokens, indexes, namesToken),
    text: rarityOf(tokens, indexes, (index, token) => index.tokens.has(token)),
  }
  const ranked = indexes
    .map((index) => rankTool(index, tokens, target, rarity, reading))
    .filter(({ score }) => tokens.length === 0 || named.length > 0 || score > 0)
    .sort((a, b) => b.score - a.score || a.tool.name.localeCompare(b.tool.name))
  return (named.length > 1 ? ranked : withoutWeakRunnersUp(ranked))
    .slice(0, limit)
    .map((entry) => DETACH_FROM_TICKET.test(asked) ? withoutTicketDelete(entry) : entry)
}

function fieldType(node: SchemaNode, depth = 0): string {
  if (node.const !== undefined) return String(node.const)
  if (node.enum) {
    const values = node.enum.slice(0, MAX_ENUM_VALUES).map(String)
    return [...values, ...(node.enum.length > MAX_ENUM_VALUES ? ['...'] : [])].join('|')
  }
  const variants = node.anyOf ?? node.oneOf
  if (variants) return [...new Set(variants.map((variant) => fieldType(variant, depth)))].join('|')
  if (node.allOf) return [...new Set(node.allOf.map((part) => fieldType(part, depth)))].join('&')
  if (node.type === 'array') {
    const item = fieldType(node.items ?? {}, depth)
    return /[|&]/.test(item) && !item.startsWith('{') ? `(${item})[]` : `${item}[]`
  }
  if (node.type === 'object' && node.properties && depth < MAX_TYPE_DEPTH) {
    const required = new Set(node.required)
    const fields = Object.entries(node.properties).map(([key, child]) => `${key}${required.has(key) ? '' : '?'}:${fieldType(child, depth + 1)}`)
    return `{${fields.join(',')}}`
  }
  if (Array.isArray(node.type)) return node.type.join('|')
  return node.format ?? node.type ?? 'any'
}

function fieldSummary(node: SchemaNode): string {
  const codes = node.description?.match(NUMBER_CODES)?.[0]
  return codes ? `${fieldType(node)} (${codes})` : fieldType(node)
}

function summarizeFields(schema: SchemaNode): FieldSummary {
  const alternatives = (schema.anyOf ?? []).flatMap((variant) => variant.required ?? [])
  return {
    ...(schema.description ? { description: schema.description } : {}),
    ...(schema.required?.length ? { required: schema.required } : {}),
    ...(alternatives.length ? { requiredOneOf: alternatives } : {}),
    fields: Object.fromEntries(Object.entries(schema.properties ?? {}).map(([key, node]) => [key, fieldSummary(node)])),
  }
}

function wireBytes(payload: CodeSearchPayload): number {
  return Buffer.byteLength(JSON.stringify({
    content: [{ type: 'text', text: JSON.stringify(payload) }],
    structuredContent: payload,
  }))
}

function toolOutline({ tool, actions, matchedActions }: RankedTool): CodeSearchTool {
  return {
    name: tool.name,
    description: summaryForToolName(tool.name, firstSentence(tool.description.replace(/^Does: /, ''))),
    matchedActions,
    inputSchema: { type: 'object', ...(actions.size ? { required: ['action'] } : {}) },
  }
}

function withFields(outline: CodeSearchTool, ranked: RankedTool, action?: string): CodeSearchTool {
  if (action === undefined) {
    return { ...outline, inputSchema: { type: 'object', ...summarizeFields(ranked.schema) } }
  }
  return {
    ...outline,
    inputFields: { ...outline.inputFields, [action]: summarizeFields(ranked.actions.get(action) ?? {}) },
  }
}

function callSignature({ tool, schema, actions, matchedActions: [action] }: RankedTool): string {
  const required = (action === undefined ? schema : actions.get(action))?.required ?? []
  const input = `{ ${[...required, '...'].join(', ')} }`
  return `hypertask.call('${tool.name}', ${action === undefined ? input : `{ action: '${action}', input: ${input} }`})`
}

function withCallShape(outline: CodeSearchTool, ranked: RankedTool): CodeSearchTool {
  const outputs = Object.entries(CODE_OUTPUTS[outline.name] ?? {}).filter(([action]) => outline.matchedActions.includes(action))
  const rowKeys = outputs.find(([action]) => action === outline.matchedActions[0])?.[1].keys
  return {
    ...outline,
    callSignature: callSignature(ranked),
    ...(rowKeys ? { rowKeys } : {}),
    ...(outputs.length ? { resultRows: Object.fromEntries(outputs.map(([action, { path, keys }]) => [action, `${path}: ${keys.join(', ')}`])) } : {}),
  }
}

export function buildCodeActionIndex(): string {
  return CONSOLIDATED_TOOL_DESCRIPTIONS
    .map(({ name, actions }) => `${name.replace(/^hypertask_/, '')}: ${Object.keys(actions).join(',')}`)
    .join('\n')
}

export function searchCodeCatalog(tools: readonly PortableTool[], query: string, limit: number): CodeSearchPayload {
  const unsupported = unsupportedRequestGuidance(query, tools)
  if (unsupported) return { tools: [], guidance: unsupported }
  const ranked = rankTools(tools, query, limit)
  if (!ranked.length) return { tools: [], guidance: NO_MATCH_GUIDANCE }
  const hint = WAITING_ON_ME.test(query) && ranked[0].tool.name === 'hypertask_inbox' ? [WAITING_ON_ME_GUIDANCE]
    : UNDO_TICKET_DELETE.test(query) ? [RESTORE_DELETED_TICKET_GUIDANCE]
    : DELETE_ATTACHMENT_REQUEST.test(query) ? [DELETE_ATTACHMENT_GUIDANCE]
    : UNARCHIVE_BOARD.test(query) && ranked[0].tool.name === 'hypertask_projects' ? [UNARCHIVE_BOARD_GUIDANCE] : []
  const shortened = [...hint, OMISSION_GUIDANCE].join(' ')
  const fits = (entries: CodeSearchTool[]) => wireBytes({ tools: entries, guidance: shortened }) <= CODE_SEARCH_MAX_BYTES
  let entries = ranked.map(toolOutline)
  while (entries.length > 1 && !fits(entries)) entries = entries.slice(0, -1)
  let complete = entries.length === ranked.length
  ranked.slice(0, entries.length).forEach((candidate, index) => {
    const targets = candidate.actions.size ? candidate.matchedActions : [undefined]
    for (const action of targets) {
      const expanded = entries.map((entry, position) => position === index ? withFields(entry, candidate, action) : entry)
      if (fits(expanded)) entries = expanded
      else complete = false
    }
    const described = entries.map((entry, position) => position === index ? withCallShape(entry, candidate) : entry)
    if (fits(described)) entries = described
  })
  const guidance = complete ? hint.join(' ') : shortened
  return { tools: entries, ...(guidance ? { guidance } : {}) }
}

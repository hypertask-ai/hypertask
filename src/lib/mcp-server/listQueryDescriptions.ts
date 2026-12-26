import { buildToolName } from './config/mcp-standards'

export const LIST_QUERY_DESCRIPTION_SUFFIX =
  ' Shared list params: query, filter (section, section_not, label, assignee, status, updated_since, has_pr), sort, fields, limit, and cursor. Same names on every list tool. For task list and search, filter.section_not takes a comma-separated list of column titles to leave out. filter.has_pr=red matches a red PR badge (failing checks or a closed PR). Task example: fields=ticket_number,title. Unknown fields are refused with the allowed names.'

const LIST_QUERY_DESCRIPTION_TOOLS = new Set([
  buildToolName('search_tasks'),
  buildToolName('list_projects'),
  buildToolName('list_labels'),
  buildToolName('section'),
  buildToolName('get_comments_for_task'),
  buildToolName('list_agents'),
])

export function withListQueryDescription(
  name: string,
  description: string,
): string {
  if (
    LIST_QUERY_DESCRIPTION_TOOLS.has(name) &&
    !description.includes('Shared list params')
  ) {
    const suffix = name === buildToolName('list_projects')
      ? ' Shared list params: query, filter (status), sort (title or createdAt, optionally :asc or :desc), fields, limit, and cursor. Boards do not track update times; updatedAt sorting and filter.updated_since are unsupported.'
      : LIST_QUERY_DESCRIPTION_SUFFIX
    return `${description}${suffix}`
  }
  return description
}

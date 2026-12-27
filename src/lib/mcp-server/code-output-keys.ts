type CodeOutput = { path: string; keys: readonly string[] }

const output = (path: string, keys: string): CodeOutput => ({ path, keys: keys.split(' ') })

const TICKET = 'id ticket title status assignee due'
const REPORT = 'id project_id slug title created_at updated_at url'
const DECISION = 'id taskId question options status answer answerNote createdAt answeredAt commentId'

export const CODE_OUTPUTS: Readonly<Record<string, Readonly<Record<string, CodeOutput>>>> = {
  hypertask_tasks: {
    list: output('data.tasks[]', TICKET),
    get: output('data.tasks[]', `${TICKET} description sub_tasks skill_context`),
    next: output('data.tasks[]', TICKET),
  },
  hypertask_projects: {
    list: output('data.projects[]', 'id title name uniqueIdentifier owner memberCount taskCount defaultSections sections labels status createdAt teamId'),
    members: output('data.members[]', 'id displayName email'),
    manifest: output('data', 'projectId boardTitle columns transitions'),
    playbook: output('data', 'projectId playbook'),
  },
  hypertask_sections: {
    list: output('data.sections[]', 'id section_title name projectId visibility deleted ranking isDone autoAssign taskCount role'),
  },
  hypertask_labels: { list: output('data.labels[]', 'id name') },
  hypertask_comments: {
    list: output('data.comments[]', 'id text commentText createdAt editedAt kind editedBy creator agent agent_display_name attachments reactions'),
  },
  hypertask_inbox: {
    list: output('data.user_notifications[]', 'id type status seen createdAt projectId project task user fromUser'),
  },
  hypertask_views: {
    list: output('data.views[]', 'id title slug url visibility createdAt lastUsedAt owner project is_default'),
    get: output('data.view', 'id title slug url visibility board_sorting_mode board_sorting_order board_filters board_columns_view project is_default'),
  },
  hypertask_pages: {
    list: output('data.pages[]', 'id publicId title parentPageId projectId project updatedAt linkedTasks'),
    get: output('data.page', 'id publicId title version content_type task linkedTasks subPages updatedAt'),
    search: output('data.pages[]', 'id publicId title projectId parentPageId updatedAt snippet'),
  },
  hypertask_reports: {
    list: output('data.reports[]', REPORT),
    get: output('data.report', REPORT),
    velocity: output('data.report', 'generatedAt range granularity buckets totals speed now people'),
  },
  hypertask_agents: {
    list: output('data.agents[]', 'id display_name revoked created_at visibility boards team_bound'),
  },
  hypertask_time: {
    running: output('data.timers[]', 'id startedAt pausedAt elapsedSeconds task'),
    report: output('data.entries[]', 'id userName note task startedAt endedAt pausedAt createdAt seconds canManage'),
  },
  hypertask_decisions: {
    list: output('data.decision_requests[]', DECISION),
    get: output('data.decision_request', DECISION),
  },
  hypertask_search: {
    tasks: output('data.tasks[]', TICKET),
    related: output('data.related[]', TICKET),
    semantic: output('data.documents[]', 'type project_id ticket title text updated_at'),
    help: output('data.articles[]', 'title url text'),
  },
}

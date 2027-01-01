const SCALARS = {
  int: { type: "integer" },
  num: { type: "number" },
  str: { type: "string" },
  bool: { type: "boolean" },
  date: { type: "string", format: "date-time" },
  obj: { type: "object" },
};

const ENTITIES = {
  AgentReference: "id:str displayName:str|null photoURL:str|null",
  AgentSummary: "id:str display_name:str photo_url:str|null revoked:bool revoked_at:date|null archived:bool archived_at:date|null created_at:date visibility:str team_bound:bool boards:NamedReference[] project_ids:int[]",
  AgentPresence: "agent:AgentReference status:str lastSeenAt:date currentTask:TaskReference",
  AgentRun: "id:str agentId:str taskId:int|null chatSessionId:str|null trigger:str title:str status:str createdAt:date lastActivityAt:date stoppedBy:int|null",
  AgentRunActivity: "id:str runId:str type:str text:str link:str|null options:obj[]|null selectedOption:obj|null selectedAt:date|null selectedBy:int|null createdAt:date",
  AgentLogEntry: "id:str agentId:str agentName:str runId:str type:str text:str createdAt:date",
  AiDuplicateCheck: "model:str enabled:bool|null",
  AiFundingSource: "configured:bool source:str|null",
  AiModelStatus: "id:str optionId:str label:str model:str lane:str capability:str status:str outcome:str stage:str|null statusCode:int|null safeError:str|null latencyMs:int checkedAt:date lastCheckedAt:date lastPassAt:date|null dailyFailDates:str[]",
  AiProviderSetting: "key:str label:str chinaHosted:bool gdprNote:str enabled:bool",
  AiTeamSettings: "teamId:str|null gdprSafeMode:bool ownKeyOnly:bool providers:AiProviderSetting[] gateway:AiFundingSource|null jev:AiDuplicateCheck unreadable:bool",
  AiUsageGroup: "key:str|int|null requests:int inputTokens:int outputTokens:int totalTokens:int cachedInputTokens:int cacheWriteInputTokens:int",
  AiUsagePeriod: "startDate:str endDate:str",
  AiUsageTotals: "requests:int inputTokens:int outputTokens:int totalTokens:int",
  AiSession: "id:str project_id:int|null task_id:int|null title:str|null created_at:date updated_at:date",
  Attachment: "id:int fileName:str fileType:str fileSize:int|str fileSource:str url:str",
  BoardAccessRequest: "id:str status:str expiresAt:date resolutionReason:str|null canApprove:bool accessPresent:bool nextStep:str",
  BoardColumn: "id:int title:str position:str role:str wipLimit:int|null",
  BoardGithubAvailable: "repositoryId:str fullName:str installationId:str isPrivate:bool onOtherBoard:bool",
  BoardGithubConnected: "repositoryId:str|null fullName:str provenance:str installationId:str|null isPrivate:bool|null",
  BoardGithubInstallation: "id:str accountLogin:str accountType:str installedByMe:bool",
  BoardHygieneColumn: "id:int title:str openTickets:int staleTickets:int wipLimit:int|null overLimit:int|null",
  BoardHygieneReport: "untaggedOpenTickets:int unusedTags:LabelReference[] staleAfterDays:int columns:BoardHygieneColumn[] duplicateGroups:LabelDuplicateGroup[] missingViews:LabelReference[] titleCaseChanges:LabelRename[]",
  BoardMember: "id:int|str displayName:str email:str owner:UserReference",
  BoardMembership: "id:int|null userId:int displayName:str|null email:str|null",
  BoardPlaybook: "definition_of_done:str[] working_rules:str notes:str",
  ChatMessage: "id:str sessionId:str roomId:str role:str content:str text:str userName:str|null createdAt:date author:obj|null proposal:obj|null",
  CommentReaction: "id:str emoji:str userId:int createdAt:date isAgent:bool agent:AgentReference",
  CommentSummary: "id:int text:str commentText:str kind:str|null type:str creatorId:int creator:UserReference agent:AgentReference agent_display_name:str attachments:Attachment[] reactions:CommentReaction[] createdAt:date editedAt:date|null editedBy:obj|null",
  CustomFieldSummary: "id:str projectId:int name:str type:str ranking:str showInRail:bool|null showInTable:bool|null valueCount:int createdAt:date",
  DraftSummary: "id:int taskId:int ticketNumber:str draftType:str text:str status:str updatedAt:date createdBy:UserReference",
  FeatureFlag: "key:str kind:str mode:str description:str keep:bool ticketId:str|null ticketUrl:str|null ticketTitle:str|null shippedOn:str|null removalTaskId:int|null updatedAt:date|null releasedAt:date|null lastChange:obj|null",
  FeatureFlagReview: "id:int key:str mode:str reviewerUserId:int reviewerAgentId:str aiReviewUrl:str independentReview:str liveQaUrl:str inboxCyclePassed:bool deployedSha:str|null createdAt:date usedAt:date|null usedByChangeId:int|null",
  HelloBoard: "id:int name:str title:str boardUrl:str taskUrlTemplate:str",
  HelloCapabilities: "decisions:str tasks:str batch:str comments:str pages:str leases:str evidence:str sessions:str escalate:str nextTask:str webhooks:str reactions:str abilities:str agent_chat:str features:str",
  HelloConvention: "projectId:int boardTitle:str playbook:BoardPlaybook|null instructions:str|null",
  HelloStartBoard: "id:int title:str boardUrl:str",
  HelloStep: "step:str command:str tool:str arguments:HelloStepArguments",
  HelloStepArguments: "action:str input:HelloStepInput",
  HelloStepInput: "project_id:int title:str",
  HelloUrlFormats: "ticket:str comment:str board:str boardView:str inboxSplit:str page:str rules:str",
  InboxItemSummary: "id:int|str type:str status:str seen:bool waitingOnSynthetic?:bool userId:int agentId:str|null fromUserId:int|null fromAgentId:str|null projectId:int|null taskId:int|null commentId:int|null message:str|null createdAt:date archivedAt:date|null project:obj|null task:obj|null comment:obj|null fromUser:obj|null fromAgent:obj|null",
  InstructionAttachment: "id:int createdAt:date fileType:str fileSource:str fileName:str fileSize:str|null descriptionId:str|null commentId:int|null chatMessageId:str|null AI_Custom_Instructions_id:int|null taskId:int|null",
  LabelDuplicateGroup: "canonical:LabelReference labels:LabelReference[]",
  LabelReference: "id:str name:str",
  LabelRename: "id:str name:str suggestedName:str",
  LabelSummary: "id:str name:str color:str",
  ManagementKey: "id:str name:str|null start:str|null permissions:obj|null enabled:bool lastRequest:date|null expiresAt:date|null createdAt:date teamScoped:bool team:obj|null",
  NamedReference: "id:int name:str title:str|null",
  PageSummary: "id:int publicId:str title:str projectId:int project:NamedReference parentPageId:int|null version:int content_type:str url:str taskId:int|null task:TaskReference|null linkedTasks:TaskReference[] archived:bool createdAt:date updatedAt:date|null",
  ProjectInstruction: "id:int projectId:int visibility:str customInstruction:str source_selected:str|null model_selected:str|null lastUpdatedAt:date attachments:InstructionAttachment[]",
  ProjectSummary: "id:int title:str|null name:str description:str uniqueIdentifier:str ownerId:int owner:UserReference memberCount:int taskCount:int defaultSections:str[] sections:SectionSummary[] labels:LabelSummary[] status:str teamId:str|null createdAt:date",
  ReportSummary: "id:int project_id:int slug:str title:str description:str|null body_html:str created_at:date updated_at:date url:str",
  SectionSummary: "id:int section_title:str name:str projectId:int visibility:bool deleted:bool ranking:str isDone:bool|null autoAssign:int|str|null taskCount:int",
  SkillSummary: "id:int projectId:int|null userId:int|null slug:str name:str description:str|null argumentHint:str|null body:str sourceUrl:str|null enabled:bool status:str createdById:int|null createdAt:date updatedAt:date",
  MyTask: "task_id:int ticket_number:str|null title:str section:str|null due_date:date|null priority:str|null overdue:bool url:str",
  MyTasksBoard: "project_id:int board:str total:int overdue:int tasks:MyTask[]",
  TaskAgentActivity: "id:str agentName:str|null type:str text:str createdAt:date",
  TaskBatchResult: "task_id:int success:bool task:TaskDetail error:str code:str field:str status:int",
  TaskContextComment: "id:int author:str text:str createdAt:date",
  TaskDescriptionVersion: "id:int version:int content:str author_id:int|null agent_id:str|null note:str|null created_at:date",
  TaskDetail: "id:int ticketNumber:str previousTicketNumbers:str[] title:str description:str section:str sectionId:int boardId:int boardTitle:str projectId:int status:str priority:TaskPriority estimate:TaskEstimate dueDate:str riskLevel:str acceptanceCriteria:str verifyCommand:str agent:AgentReference assignees:TaskAssignee[] followers:UserReference[] labels:LabelSummary[] attachments:Attachment[] totalComments:int waitingOnUserId:int|null waitingOnAgentId:str|null blockerCommentId:int|null createdAt:date updatedAt:date permanentlyDeleteAt:date|null",
  TaskAssignee: "id:int email:str displayName:str type:str agentId:str agent:AgentReference agentAssigner:AgentReference",
  TaskEstimate: "id:str estimate_index:int estimate_value:str estimate_full_value:str",
  TaskEvidence: "id:int type:str title:str|null url:str|null summary:str|null agentId:str|null createdAt:date",
  TaskIdentifier: "task_id:int ticket_number:str unique_index:int project_id:int",
  TaskKeyCollision: "requestedKey:str liveTaskId:int liveTicketNumber:str|null movedTaskId:int movedTicketNumber:str|null movedProjectId:int movedUniqueIndex:int message:str",
  TaskLease: "taskId:int holder:str agentId:str|null leaseToken:str expiresAt:date",
  TaskPriority: "id:str priority_index:int Priority_Value:str",
  TaskPullRequest: "id:str repositoryOwner:str repositoryName:str number:int url:str title:str lifecycle:str checkState:str headSha:str|null updatedAt:date displayState:str",
  TaskReference: "id:int ticketNumber:str|null title:str projectId:int uniqueIndex:int|null url:str score:num",
  TaskRelation: "id:int sourceTaskId:int targetTaskId:int relationType:str",
  TaskRelationLink: "relationType:str direction:str otherTask:TaskRelationTarget",
  TaskRelationTarget: "id:int ticketNumber:str|null title:str status:str projectId:int uniqueIndex:int url:str",
  TaskRelatedContext: "id:int ticketNumber:str title:str uniqueIndex:int section:str assignees:TaskAssignee[] agentActivities:TaskAgentActivity[] relationType:str direction:str",
  TaskSavedContent: "id:str type:str",
  StoredTask: "id:int ticketNumber:str|null projectId:int status:str archivedAt:date|null permanentlyDeleteAt:date|null",
  TaskSkill: "id:int slug:str name:str body:str sourceUrl:str|null status:str",
  TaskSkillContext: "active_skills:TaskSkill[] summary:str instructions:str scope:str",
  TaskSession: "sessionId:str taskId:int resumeCommand:str|null status:str agentId:str|null startedById:int|null createdAt:date lastSeenAt:date",
  TaskShare: "taskId:int ticketNumber:str|null isPublic:bool link:str|null shareType:str|null",
  TaskSummary: "id:int ticketNumber:str previousTicketNumbers:str[] uniqueIndex:int title:str description:str section:str sectionId:int sectionIsDone:bool boardId:int boardTitle:str projectId:int parent_id:int parent_task:TaskReference sub_tasks:TaskReference[] status:str priority:str|TaskPriority|null dueDate:str score:num assignees:TaskAssignee[] assigneeCount:int labels:LabelSummary[] labelCount:int commentCount:int agent:AgentReference waitingOnUserId:int|null blockerCommentId:int|null createdAt:date updatedAt:date permanentlyDeleteAt:date|null url:str",
  TaskTreeNode: "id:int ticketNumber:str title:str uniqueIndex:int children:TaskTreeNode[]",
  TaskWaitingOn: "id:int blockerCommentId:int|null waitingOnUserId:int|null waitingOnAgentId:str|null waitingOnSetById:int|null waitingOnSetAt:date|null",
  TaskWriterFieldValue: "fieldId:str value:str|num",
  TaskWriterSkill: "slug:str name:str",
  UserReference: "id:int email:str displayName:str|null",
  ViewSummary: "id:str title:str|null slug:str|null url:str|null visibility:str projectId:int project:NamedReference owner:UserReference is_default:bool is_applied:bool board_sorting_mode:str board_sorting_order:str board_subtask_setting:str board_empty_sections:str createdAt:date lastUsedAt:date|null",
};

const FIELD_NOTES = {
  InboxItemSummary: {
    id: "Notification ID. A Blocked by you row has a string ID: a minus sign and the task ID",
    waitingOnSynthetic: "True on Blocked by you rows, which come from a waiting task instead of a stored notification",
  },
  "GET /api/mcp/tasks/search": { partial: "True when more tasks matched than the search examined, so results and total may be incomplete" },
};

const RUN = "success:bool run:AgentRun";
const ACTIVITY = "success:bool activity:AgentRunActivity duplicate:bool";
const AGENT = "success:bool agent:AgentSummary";
const AGENT_LIST = "success:bool agents:AgentSummary[] total?:int nextCursor?:str|null";
const AGENT_CREATED = "201 success:bool agent:AgentSummary token:str message:str";
const AI_SESSION = "success:bool session:AiSession";
const GITHUB = "success:bool projectId:int version:str canConnect:bool installations:BoardGithubInstallation[] connected:BoardGithubConnected[] available:BoardGithubAvailable[] githubUnavailable:bool";
const HELLO = "success:bool user:UserReference boards:HelloBoard[] boardsTotal:int boardsTruncated:bool urlFormats:HelloUrlFormats capabilities:HelloCapabilities conventions:HelloConvention[] conventionsTruncated:bool agent:AgentReference|null startBoard:HelloStartBoard|null nextSteps:HelloStep[]";
const INSTRUCTION = "success:bool instruction:ProjectInstruction|null";
const LEASE = "success:bool lease:TaskLease";
const PLAYBOOK = "success:bool projectId:int playbook:BoardPlaybook|null";
const RELATED = "success:bool related:TaskReference[]";
const SHARE = "success:bool share:TaskShare";
const STORED_TASK = "success:bool task:StoredTask|null";
const TASK = "success:bool task:TaskDetail";
const VIEW = "success:bool view:ViewSummary";
const DONE = "SuccessResponse";
const FILE = "file";

export const RESPONSE_FIELDS = {
  "GET /api/mcp/admin/agents": AGENT_LIST,
  "POST /api/mcp/admin/agents": AGENT_CREATED,
  "DELETE /api/mcp/admin/agents": AGENT,
  "POST /api/mcp/admin/agents/[agentId]/token": "success:bool token:str message:str",
  "GET /api/mcp/admin/connections": "success:bool connections:obj[]",
  "GET /api/mcp/admin/keys": "success:bool keys:ManagementKey[] teams:obj[]",
  "POST /api/mcp/admin/keys": "success:bool key:str apiKey:ManagementKey warning:str",
  "DELETE /api/mcp/admin/keys": DONE,
  "GET /api/mcp/admin/team-gateway-keys": "success:bool keys:obj[]",
  "POST /api/mcp/admin/team-gateway-keys": "success:bool keys:obj[]",
  "POST /api/mcp/admin/tokens": "success:bool token:str jti:str expires_at:date|null warning:str",
  "DELETE /api/mcp/admin/tokens": "success:bool revoked_all?:bool revoked_jti?:str",
  "GET /api/mcp/agents": AGENT_LIST,
  "GET /api/mcp/agents/analytics": "success:bool projectId:int agentCount:int fleet:obj[]",
  "POST /api/mcp/agents/board-access-requests": "200,201 success:bool created:bool cooldown?:bool retryAfter?:int request:BoardAccessRequest",
  "GET /api/mcp/agents/board-access-requests/[requestId]": "success:bool request:BoardAccessRequest",
  "POST /api/mcp/agents/create": AGENT_CREATED,
  "GET /api/mcp/agents/presence": "success:bool agents:AgentPresence[]",
  "POST /api/mcp/agents/revoke": AGENT,
  "POST /api/mcp/agents/rotate-token": "success:bool token:str message:str",
  "GET /api/mcp/agents/runs/[id]": RUN,
  "GET /api/mcp/agents/runs/[id]/activities": "success:bool activities:AgentRunActivity[]",
  "POST /api/mcp/agents/runs/[id]/activities": ACTIVITY,
  "POST /api/mcp/agents/runs/[id]/activities/[activityId]/select": ACTIVITY,
  "POST /api/mcp/agents/runs/[id]/stop": RUN,
  "POST /api/mcp/agents/runtime-heartbeat": "success:bool heartbeat_at:date",
  "POST /api/mcp/agents/[agentId]": `201 ${RUN}`,
  "PATCH /api/mcp/agents/[agentId]": `${AGENT} changes?:obj acted_by?:obj warning?:str already_running?:bool token?:str`,
  "DELETE /api/mcp/agents/[agentId]": `${AGENT} cleanup:obj`,
  "POST /api/mcp/agents/[agentId]/archive": AGENT,
  "POST /api/mcp/ai/improve": "success:bool html:str command:str model:str",
  "GET /api/mcp/ai/models/status": "success:bool checkedAt:date|null state:str reason:str|null stateCheckedAt:date|null configured:bool configuredReason:str|null models:AiModelStatus[] settings:AiTeamSettings",
  "GET /api/mcp/ai/sessions": "success:bool sessions?:AiSession[] total?:int limit?:int offset?:int session?:AiSession message_total?:int message_limit?:int message_offset?:int",
  "POST /api/mcp/ai/sessions": AI_SESSION,
  "PATCH /api/mcp/ai/sessions/[sessionId]": AI_SESSION,
  "DELETE /api/mcp/ai/sessions/[sessionId]": "success:bool deleted:bool id:str",
  "POST /api/mcp/ai/task-writer": "success:bool html:str title:str|null priority?:int estimate?:int mode:str model:str provider:str labelIds?:str[] customFields?:TaskWriterFieldValue[] skills:TaskWriterSkill[]",
  "GET /api/mcp/ai/usage": "success:bool projectId?:int groupBy?:str totalTokens?:int groups?:AiUsageGroup[] teamId?:str period?:AiUsagePeriod spendUsd?:num|null usage?:AiUsageTotals",
  "POST /api/mcp/assignees/assign": "success:bool assignees:obj[] assignStatus:str assignmentOutcome?:str agent?:AgentReference",
  "POST /api/mcp/chat/activity": "success:bool duplicate:bool",
  "POST /api/mcp/chat/heartbeat": "success:bool heartbeat_at:date",
  "GET /api/mcp/chat/pending": "success:bool messages:ChatMessage[]",
  "POST /api/mcp/chat/rooms/messages/[messageId]/handled": DONE,
  "GET /api/mcp/chat/rooms/pending": "success:bool messages:ChatMessage[]",
  "GET /api/mcp/chat/rooms/[roomId]/messages": "success:bool room:obj agents:AgentReference[] messages:ChatMessage[] budget:obj",
  "POST /api/mcp/chat/rooms/[roomId]/messages": "success:bool message:ChatMessage duplicate:bool turnLimitReached?:bool",
  "GET /api/mcp/chat/sessions/[sessionId]/messages": "success:bool session:obj messages:ChatMessage[]",
  "POST /api/mcp/chat/sessions/[sessionId]/messages": "success:bool message:ChatMessage duplicate?:bool",
  "GET /api/mcp/comments": "success:bool comments:CommentSummary[] total:int limit:int offset:int nextCursor?:str|null agent_activity?:AgentLogEntry[] skill_context?:obj",
  "PATCH /api/mcp/comments/[comment_id]": "success:bool comment:CommentSummary",
  "DELETE /api/mcp/comments/[comment_id]": DONE,
  "POST /api/mcp/comments/[comment_id]/reactions": "success:bool active:bool changed:bool reaction:CommentReaction|null reactions:CommentReaction[]",
  "DELETE /api/mcp/custom-fields/[fieldId]": "success:bool deletedValues:int message:str",
  "GET /api/mcp/features": "success:bool scope:str features:obj[]",
  "POST /api/mcp/feedback": "success:bool ticketNumber?:str url?:str deduped?:bool count?:int filed?:bool reason?:str error?:str",
  "GET /api/mcp/flags": "flags?:FeatureFlag[] flag?:FeatureFlag",
  "PATCH /api/mcp/flags": "flag:FeatureFlag previousMode:str|null",
  "POST /api/mcp/flags/reviews": "201 review:FeatureFlagReview",
  "GET /api/mcp/hello": HELLO,
  "POST /api/mcp/hello": HELLO,
  "GET /api/mcp/inbox/composition": "success:bool project:NamedReference users:obj[]",
  "POST /api/mcp/inbox/move": "success:bool message:str taskId:int userId:int",
  "POST /api/mcp/manager-leases": "ok:bool action:str expiresAt:date|null",
  "POST /api/mcp/pages/archive": "ok:bool",
  "POST /api/mcp/pages/create": "page:PageSummary warnings?:str[]",
  "POST /api/mcp/pages/update": "page:PageSummary",
  "GET /api/mcp/pages/versions": "versions:obj[]",
  "POST /api/mcp/projects/archive": "success?:bool project?:ProjectSummary message?:str",
  "PATCH /api/mcp/projects/[projectId]": "success:bool project:ProjectSummary",
  "GET /api/mcp/projects/[projectId]/github": GITHUB,
  "PUT /api/mcp/projects/[projectId]/github": GITHUB,
  "GET /api/mcp/projects/[projectId]/instructions": INSTRUCTION,
  "PUT /api/mcp/projects/[projectId]/instructions": INSTRUCTION,
  "GET /api/mcp/projects/[projectId]/manifest": "success:bool projectId:int boardTitle:str columns:BoardColumn[] transitions:str report?:BoardHygieneReport|null",
  "GET /api/mcp/projects/[projectId]/members": "success:bool projectId:int members:BoardMember[]",
  "POST /api/mcp/projects/[projectId]/members": "success:bool projectId:int status:str member?:BoardMembership agent?:AgentReference inviteId?:str|null",
  "GET /api/mcp/projects/[projectId]/playbook": PLAYBOOK,
  "PUT /api/mcp/projects/[projectId]/playbook": PLAYBOOK,
  "PATCH /api/mcp/projects/[projectId]/sections/[sectionId]": "success:bool section:SectionSummary message:str",
  "DELETE /api/mcp/projects/[projectId]/sections/[sectionId]": DONE,
  "POST /api/mcp/reports/create": "success:bool report:ReportSummary",
  "POST /api/mcp/reports/update": "success:bool report:ReportSummary",
  "POST /api/mcp/tasks/archive": STORED_TASK,
  "GET /api/mcp/tasks/attachments": FILE,
  "POST /api/mcp/tasks/batch": "success:bool tasks?:TaskDetail[] notFound?:int[]|str[]|TaskIdentifier[] results?:TaskBatchResult[] reusedKeyCollisions?:TaskKeyCollision[]",
  "POST /api/mcp/tasks/card-actions": "success:bool action:str active:bool saved_content?:TaskSavedContent[]",
  "GET /api/mcp/tasks/context": `${TASK} parent:TaskReference|null subtasks:TaskReference[] relatedTasks:TaskRelatedContext[] comments:TaskContextComment[] pullRequests:TaskPullRequest[] linkedPRs:str[] linkedPRsTruncated:bool commentCount:int truncated:bool skill_context?:TaskSkillContext agentActivities?:TaskAgentActivity[] reusedKeyCollisions?:TaskKeyCollision[]`,
  "POST /api/mcp/tasks/delete": STORED_TASK,
  "POST /api/mcp/tasks/description-restore": "ok:bool restored_from_version:int",
  "GET /api/mcp/tasks/description-versions": "versions:TaskDescriptionVersion[]",
  "POST /api/mcp/tasks/escalate": "success:bool escalated:bool taskId:int commentId:int",
  "GET /api/mcp/tasks/evidence": "success:bool taskId:int evidence:TaskEvidence[]",
  "POST /api/mcp/tasks/evidence": "success:bool evidence:TaskEvidence",
  "POST /api/mcp/tasks/follow": "success:bool taskId:int action:str following:bool starred:bool remindAt:date|null reminderId:int|null",
  "POST /api/mcp/tasks/lease/claim": LEASE,
  "POST /api/mcp/tasks/lease/heartbeat": LEASE,
  "POST /api/mcp/tasks/lease/release": "success:bool taskId:int released:bool",
  "GET /api/mcp/tasks/mine": "success:bool total:int overdue_total:int board_count:int returned:int truncated:bool boards:MyTasksBoard[]",
  "POST /api/mcp/tasks/move": `${TASK} message:str agent?:AgentReference`,
  "GET /api/mcp/tasks/next": "success:bool tasks:TaskSummary[] total:int",
  "GET /api/mcp/tasks/related": RELATED,
  "POST /api/mcp/tasks/related": RELATED,
  "GET /api/mcp/tasks/relations": "success:bool relations:TaskRelationLink[]",
  "POST /api/mcp/tasks/relations": "success:bool relation:TaskRelation",
  "DELETE /api/mcp/tasks/relations": "success:bool deleted:int",
  "GET /api/mcp/tasks/search": "success:bool tasks:TaskSummary[] total:int partial?:bool boardId?:int nextCursor?:str|null reusedKeyCollisions?:TaskKeyCollision[]",
  "GET /api/mcp/tasks/session": "success:bool taskId:int sessions:TaskSession[]",
  "POST /api/mcp/tasks/session": "success:bool session:TaskSession",
  "GET /api/mcp/tasks/share": SHARE,
  "POST /api/mcp/tasks/share": SHARE,
  "GET /api/mcp/tasks/tree": "success:bool tree:TaskTreeNode",
  "POST /api/mcp/tasks/waiting-on": "success:bool task:TaskWaitingOn",
  "GET /api/mcp/tasks/[taskId]/agent-activity": "success:bool activities:AgentLogEntry[]",
  "POST /api/mcp/teams/[teamId]/boards": "success:bool team_id:str board:obj sections:obj[] labels:obj[] tasks:obj[] message:str correlationId?:str",
  "POST /api/mcp/time/delete": "success:bool deleted:int|str",
  "POST /api/mcp/time/update": "success:bool entry:TimeEntrySummary",
  "GET /api/mcp/token": "success:bool hasToken:bool expiresAt?:date message:str",
  "POST /api/mcp/token": "success:bool token:str expiresAt?:date message:str",
  "DELETE /api/mcp/token": DONE,
  "POST /api/mcp/token/refresh": "success:bool token:str expiresAt:date",
  "GET /api/mcp/view/[viewId]": VIEW,
  "PATCH /api/mcp/view/[viewId]": VIEW,
  "DELETE /api/mcp/view/[viewId]": VIEW,
  "POST /api/mcp/view/[viewId]/apply": `${VIEW} applied_view_id:str|null is_default:bool`,
  "POST /api/mcp/webhooks/[id]/test": "success:bool delivered:bool",
};

const LISTED_ENTITIES = {
  agent: "AgentReference",
  agent_notifications: "InboxItemSummary", user_notifications: "InboxItemSummary", customField: "CustomFieldSummary", customFields: "CustomFieldSummary", draft: "DraftSummary", drafts: "DraftSummary",
  labels: "LabelSummary", page: "PageSummary", pages: "PageSummary", projects: "ProjectSummary",
  section: "SectionSummary", sections: "SectionSummary", skill: "SkillSummary", skills: "SkillSummary",
  task: "TaskDetail", tasks: "TaskSummary", view: "ViewSummary", views: "ViewSummary",
};
const REGISTRY_ENTITIES = {
  agent_invocations: "AgentInvocation", blockers: "BlockerItemSummary", decision_request: "DecisionSummary", decision_requests: "DecisionSummary",
  entry: "TimeEntrySummary", subscription: "WebhookSummary", subscriptions: "WebhookSummary",
};

const SHAPE_KEYWORDS = ["properties", "$ref", "allOf", "oneOf", "anyOf", "additionalProperties"];

export function findBareObjects(node, location = "") {
  if (!node || typeof node !== "object") return [];
  const bare = [node.type].flat().includes("object") && !SHAPE_KEYWORDS.some((keyword) => keyword in node);
  return [...(bare ? [location] : []), ...Object.entries(node).flatMap(([key, child]) => findBareObjects(child, `${location}/${key}`))];
}

const reference = (name) => ({ $ref: `#/components/schemas/${name}` });

function typeSchema(text) {
  if (text.includes("|")) {
    const [first, ...others] = text.split("|");
    const schema = typeSchema(first);
    if (others.join() === "null" && schema.type) return { ...schema, type: [schema.type, "null"] };
    return { anyOf: [schema, ...others.map(typeSchema)] };
  }
  if (text.endsWith("[]")) return { type: "array", items: typeSchema(text.slice(0, -2)) };
  return text === "null" ? { type: "null" } : SCALARS[text] ?? reference(text);
}

function objectSchema(fields, notes = {}) {
  const parsed = fields.split(" ").map((field) => /^(\w+)(\??):(.+)$/.exec(field).slice(1));
  return {
    type: "object",
    properties: Object.fromEntries(parsed.map(([name, , type]) => [name, { ...typeSchema(type), ...(notes[name] ? { description: notes[name] } : {}) }])),
    required: parsed.filter(([, optional]) => !optional).map(([name]) => name),
  };
}

export function declaredResponse(entry) {
  const declared = RESPONSE_FIELDS[entry];
  if (!declared) return {};
  if (declared === FILE) return { content: { "*/*": {} } };
  const [, statuses, fields] = /^(?:([\d,]+) )?(.+)$/.exec(declared);
  return { statuses: statuses?.split(","), schema: fields.includes(":") ? objectSchema(fields, FIELD_NOTES[entry]) : reference(fields) };
}

export function createEntityComponents() {
  const schemas = { SuccessResponse: objectSchema("success:bool message?:str") };
  for (const [name, fields] of Object.entries(ENTITIES)) {
    schemas[name] = { type: "object", properties: objectSchema(fields, FIELD_NOTES[name]).properties };
  }

  function linkEntities(schema, field) {
    if (schema.anyOf) return { ...schema, anyOf: schema.anyOf.map((variant) => linkEntities(variant, field)) };
    if (schema.items) return { ...schema, items: linkEntities(schema.items, field) };
    if (!schema.properties) return schema.type === "object" && LISTED_ENTITIES[field] ? reference(LISTED_ENTITIES[field]) : schema;
    const properties = Object.fromEntries(Object.entries(schema.properties).map(([name, property]) => [name, linkEntities(property, name)]));
    const linked = { ...schema, properties };
    const name = REGISTRY_ENTITIES[field];
    if (!name) return linked;
    schemas[name] ??= linked;
    if (JSON.stringify(schemas[name]) !== JSON.stringify(linked)) throw new Error(`"${field}" does not match the ${name} schema`);
    return reference(name);
  }

  return { schemas, linkEntities };
}

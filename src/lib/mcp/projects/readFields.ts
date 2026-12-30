export const PROJECT_LIST_FIELDS: readonly string[] = [
  'id', 'title', 'description', 'name', 'uniqueIdentifier', 'ownerId', 'owner', 'memberCount', 'taskCount',
  'defaultSections', 'sections', 'labels', 'status', 'createdAt', 'teamId',
]

export const SECTION_LIST_FIELDS: readonly string[] = [
  'id', 'section_title', 'name', 'projectId', 'visibility', 'deleted', 'ranking', 'isDone', 'autoAssign', 'taskCount',
]

export const LABEL_LIST_FIELDS: readonly string[] = ['id', 'name']

import { AgentRunInputError, type RuntimeAgentRunInput } from '@/lib/agentRuns/model'
import type { AgentRunPrincipal } from '@/lib/agentRuns/service'
import { taskIdSchema, userIdSchema, type TaskId } from '@/lib/ids'
import { findTaskByIdentifier } from '@/lib/mcp/tasks/resolveTask'

type ActivityCaller = Pick<AgentRunPrincipal, 'userId' | 'agentId' | 'teamScope'>

export async function resolveRuntimeActivityTaskId(
  principal: ActivityCaller,
  input: RuntimeAgentRunInput,
): Promise<TaskId | null> {
  if (input.projectId == null) return taskIdSchema.parse(input.taskId)
  const userId = userIdSchema.parse(principal.userId)
  const lookup = (options: {
    task_id?: number | null
    unique_index?: number | null
    project_id?: number | null
  }) => findTaskByIdentifier(
    { id: userId },
    options,
    principal.agentId,
    undefined,
    principal.teamScope,
  )
  const byId = await lookup({ task_id: input.taskId, project_id: input.projectId })
  if (input.boardNumber != null) {
    if (byId) return taskIdSchema.parse(byId.id)
    const namedBoard = await lookup({ unique_index: input.boardNumber, project_id: input.projectId })
    return namedBoard ? taskIdSchema.parse(namedBoard.id) : null
  }
  const byBoardNumber = await lookup({ unique_index: input.taskId, project_id: input.projectId })
  if (byId && byBoardNumber && byBoardNumber.id !== byId.id) {
    throw new AgentRunInputError(
      'taskId matches a different task id and board number on this project; use ticket_number or unique_index',
    )
  }
  const task = byId ?? byBoardNumber
  return task ? taskIdSchema.parse(task.id) : null
}

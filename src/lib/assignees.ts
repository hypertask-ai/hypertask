import type { AgentId, UserId } from "@/lib/ids";
import type { IAgent, IAssignees, IUser } from "@/models/model";

type AssigneeRow = {
  id: number | string;
  userId?: UserId | null;
  user?: IUser | null;
  agentId?: AgentId | null;
  agent?: IAgent | null;
  displayName?: string;
  photoURL?: string;
};

export type BrandedAssignees = (IAssignees & { userId: UserId; agentId?: AgentId })[];

export const isAgentAssigneeRow = (assignee: AssigneeRow) =>
  assignee.agentId != null || assignee.agent != null;

export const assigneePublicName = (assignee: Pick<AssigneeRow, "agent" | "user" | "displayName">) =>
  assignee.agent?.displayName ??
  assignee.user?.displayName ??
  assignee.displayName ??
  "";

export const isAgentOption = (
  assignee: IUser | IAgent,
): assignee is IAgent => typeof assignee.id === "string";

export const preserveHiddenAssignedOptions = (
  visibleOptions: (IUser | IAgent)[],
  assignedOptions: (IUser | IAgent)[],
  includePeople: boolean,
  includeAgents: boolean,
) => [
  ...assignedOptions
    .filter((assignee) =>
      isAgentOption(assignee) ? !includeAgents : !includePeople,
    )
    .map((assignee) => ({ ...assignee, assigned: true })),
  ...visibleOptions,
];

export const splitAssignees = (assignees?: readonly AssigneeRow[]) => {
  const humanAssignees: IUser[] = [];
  const agentAssignees: IAgent[] = [];

  for (const assignee of assignees ?? []) {
    if (isAgentAssigneeRow(assignee)) {
      agentAssignees.push(
        assignee.agent ??
          ({
            id: assignee.agentId as IAgent["id"],
            displayName: assignee.displayName,
            photoURL: assignee.photoURL,
          } as IAgent),
      );
      continue;
    }

    humanAssignees.push(
      assignee.user ??
        ({
          id: assignee.userId ?? assignee.id,
          displayName: assignee.displayName,
          photoURL: assignee.photoURL,
        } as IUser),
    );
  }

  return { humanAssignees, agentAssignees };
};

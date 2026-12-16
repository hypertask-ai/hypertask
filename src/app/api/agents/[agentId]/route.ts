import { resolveAgentTeamScope } from "@/lib/auth/agentTeamScope";
import { withAgentScopeRequest } from "@/lib/auth/agentScope";
import { NextRequest, NextResponse } from "next/server";
import { changeTeamAgentRole } from "@/utils/controllers/agents/changeTeamAgentRole";
import prisma from "@/lib/prisma";
import { releaseRevokedAgentWork } from "@/lib/agentRuns/cleanup";
import {
  agentTokenCredentialFields,
  agentTokenMatchesStored,
  createMcpToken,
} from "@/lib/mcp/auth";
import { getAiModelOptionById } from "@/lib/aiModelOptions";
import { getProjectWhere } from "@/utils/controllers/projects/getAllIncludes";
import { UNPINNABLE_MODEL_OPTION_IDS } from "@/lib/nativeAgent/modelPin";
import type { AgentScopes } from "@/lib/mcp/agents/scopes";
import { workingOnByAgent } from "@/lib/agents/working";
import { ownedAgentSlugs, resolveOwnedAgent } from "@/lib/agents/ownedSlugs";
import { looksLikeAgentId } from "@/lib/agents/slug";
import { agentPoolScope } from "@/lib/agents/poolScope";
import {
  classifyRuntimeHealth,
  clearAgentRuntimeSnapshot,
  filterRuntimeSnapshotToBoards,
  MAX_RUNTIME_QUEUE_ITEMS,
  type AgentRuntimeQueueItem,
  readAgentRuntimeSnapshot,
  selectAgentOperationsQueue,
} from "@/lib/agents/runtimeState";
import {
  deleteOwnedAgent,
  type AgentManagementDatabase,
} from "@/lib/mcp/agents/ownedAgents";
import { buildAgentBoardAccess } from "@/lib/agents/boardAccess";
import { crossTeamAgentsEnabled, ownerTeamWhere } from "@/lib/agents/crossTeam";
import { getSessionUser } from "@/lib/auth/getSessionUser";
import {
  isVisibilityOnlyBody,
  setOwnedAgentVisibility,
} from "@/lib/agents/visibility";

async function resolveAgent(userId: number, ref: string) {
  return resolveOwnedAgent(userId, ref);
}

async function getCurrentUser(request: NextRequest) {
  const session = await getSessionUser(request.headers);
  return session ? { id: session.userId, agentId: session.agentId } : null;
}

export async function GET(
  request: NextRequest,
  props: { params: Promise<{ agentId: string }> },
) {
  return withAgentScopeRequest(request, () => getAgentDetails(request, props));
}

async function getAgentDetails(
  request: NextRequest,
  props: { params: Promise<{ agentId: string }> },
) {
  const params = await props.params;
  const user = await getCurrentUser(request);
  if (!user?.id) {
    return NextResponse.json(
      { success: false, error: "Unauthorized" },
      { status: 401 },
    );
  }

  const actingAgentId = user.agentId;
  const resolved = await resolveAgent(user.id, params.agentId);
  const agent = resolved
    ? await prisma.agent.findFirst({
    relationLoadStrategy: "join",
    where: { id: resolved.id, userId: user.id },
    select: {
      id: true,
      displayName: true,
      visibility: true,
      photoURL: true,
      createdAt: true,
      revokedAt: true,
      archivedAt: true,
      userId: true,
      permissions: true,
      runtimeType: true,
      prompt: true,
      modelOptionId: true,
      heartbeatAt: true,
      mcpTokenJti: true,
      runtimeGeneration: true,
      credentialTeamId: true,
      credentialTeamAccessBinding: true,
      crossTeamHomeTeamId: true,
      crossTeamAccessGranted: true,
      members: {
        where: {
          status: "Accepted",
          project: {
            status: "Normal",
            ...getProjectWhere(user.id),
            AND: [getProjectWhere(user.id, actingAgentId)],
          },
        },
        select: {
          project: {
            select: {
              id: true,
              name: true,
              title: true,
              team: { select: { id: true, title: true } },
            },
          },
        },
      },
    },
      })
    : null;

  if (!agent) {
    return NextResponse.json(
      { success: false, error: "Agent does not exist" },
      { status: 404 },
    );
  }

  const [lastPosted, workingByAgent, accessibleBoards, allMemberships, crossTeamEnabled, storedRuntimeSnapshot] = await Promise.all([
      prisma.comment.aggregate({
        where: {
          agentId: agent.id,
          task: {
            project: {
              ...getProjectWhere(user.id),
              AND: [getProjectWhere(user.id, actingAgentId)],
            },
          },
        },
        _max: { createdAt: true },
      }),
      workingOnByAgent([agent.id], user.id, actingAgentId),
      prisma.project.findMany({
        relationLoadStrategy: "join",
        where: {
          status: "Normal",
          ...getProjectWhere(user.id),
          AND: [getProjectWhere(user.id, actingAgentId)],
        },
        select: {
          id: true,
          name: true,
          title: true,
          team: { select: { id: true, title: true } },
        },
      }),
      prisma.member.findMany({
        relationLoadStrategy: "join",
        where: { agentId: agent.id },
        select: { project: { select: { teamId: true } } },
      }),
      crossTeamAgentsEnabled(user.id),
      readAgentRuntimeSnapshot(agent.id, agent.runtimeGeneration),
    ]);
  const eligibleBoardRowsPromise: Promise<{ id: number }[]> =
    crossTeamEnabled && !agent.revokedAt && !agent.archivedAt &&
      (!agent.credentialTeamAccessBinding || agent.credentialTeamId)
      ? prisma.project.findMany({
          where: {
            ...getProjectWhere(user.id, actingAgentId),
            id: { in: accessibleBoards.map((board) => board.id) },
            status: "Normal",
            team: ownerTeamWhere(user.id),
            ...(agent.credentialTeamId ? { teamId: agent.credentialTeamId } : {}),
          },
          select: { id: true },
        })
      : Promise.resolve([]);
  const working = workingByAgent.get(agent.id);

  const {
    permissions,
    members,
    mcpTokenJti,
    credentialTeamId: _credentialTeamId,
    credentialTeamAccessBinding: _credentialTeamAccessBinding,
    crossTeamHomeTeamId: _crossTeamHomeTeamId,
    crossTeamAccessGranted: _crossTeamAccessGranted,
    ...agentFields
  } = agent;
  const boardIds = members.map(({ project }) => project.id);
  const visibleBoardIds = new Set(boardIds);
  const runtimeSnapshot = filterRuntimeSnapshotToBoards(
    storedRuntimeSnapshot,
    visibleBoardIds,
  );
  const sourceSections = runtimeSnapshot?.sourceSections ?? [];
  const { sourceScopeWhere, eligiblePoolWhere, assignedWhere } = agentPoolScope({
    agentId: agent.id,
    boardIds,
    sourceSections,
    scopeLabel: runtimeSnapshot?.scopeLabel ?? null,
  });
  const processedReferences = runtimeSnapshot?.processedTickets ?? [];
  const countsPromise: Promise<[number | null, number, number, number, number, number | null]> = boardIds.length > 0
      ? Promise.all([
          sourceSections.length > 0
            ? prisma.task.count({
                where: {
                  AND: [
                    sourceScopeWhere,
                    { project: getProjectWhere(user.id, actingAgentId) },
                  ],
                },
              })
            : Promise.resolve(null),
          prisma.task.count({
            where: {
              AND: [
                assignedWhere,
                { project: getProjectWhere(user.id, actingAgentId) },
              ],
            },
          }),
          sourceSections.length > 0
            ? prisma.task.count({
                where: {
                  AND: [
                    sourceScopeWhere,
                    { project: getProjectWhere(user.id, actingAgentId) },
                    { assignees: { none: { agentId: { not: null } } } },
                  ],
                },
              })
            : Promise.resolve(0),
          sourceSections.length > 0
            ? prisma.task.count({
                where: {
                  AND: [
                    sourceScopeWhere,
                    { project: getProjectWhere(user.id, actingAgentId) },
                    {
                      assignees: {
                        some: {
                          agentId: { not: null, notIn: [agent.id] },
                        },
                      },
                    },
                  ],
                },
              })
            : Promise.resolve(0),
          sourceSections.length > 0 && processedReferences.length > 0
            ? prisma.task.count({
                where: {
                  AND: [
                    sourceScopeWhere,
                    { project: getProjectWhere(user.id, actingAgentId) },
                    {
                      OR: processedReferences.map(({ boardId, ticket }) => ({
                        projectId: boardId,
                        ticketNumber: ticket,
                      })),
                    },
                    { assignees: { none: { agentId: { not: null } } } },
                  ],
                },
              })
            : Promise.resolve(0),
          sourceSections.length > 0
            ? prisma.task.count({
                where: {
                  AND: [
                    eligiblePoolWhere,
                    { project: getProjectWhere(user.id, actingAgentId) },
                  ],
                },
              })
            : Promise.resolve(null),
        ])
      : Promise.resolve<[number | null, number, number, number, number, number | null]>([null, 0, 0, 0, 0, null]);
  const eligibleBySection = new Map<string, number>();
  const groupedPromise =
    boardIds.length > 0 && sourceSections.length > 0
      ? prisma.task.groupBy({
      by: ["projectId", "section"],
      where: {
        AND: [eligiblePoolWhere, { project: getProjectWhere(user.id, actingAgentId) }],
      },
      _count: { _all: true },
    })
      : Promise.resolve([]);
  const [eligibleBoardRows, [sourceTotal, assignedCount, unownedCount, specialistOwnedCount, processedUnownedCount, eligiblePool], grouped] = await Promise.all([eligibleBoardRowsPromise, countsPromise, groupedPromise]);
  const eligibleBoardIds = new Set(eligibleBoardRows.map((board) => board.id));
  for (const row of grouped) eligibleBySection.set(`${row.projectId}:${row.section}`, row._count._all);
  const sourceBreakdown = sourceSections.map(({ boardId, section }) => ({
    boardId,
    section,
    eligible: eligibleBySection.get(`${boardId}:${section}`) ?? 0,
  }));
  const runtimeHealth = agent.revokedAt
    ? "offline"
    : classifyRuntimeHealth(runtimeSnapshot);
  const runtimeIsCurrent = Boolean(
    !agent.revokedAt && runtimeSnapshot && runtimeHealth !== "offline",
  );
  const inferredTasks =
    !runtimeIsCurrent && boardIds.length > 0
      ? await prisma.task.findMany({
          where: {
            AND: [assignedWhere, { project: getProjectWhere(user.id, actingAgentId) }],
          },
          orderBy: [
            { dueDate: { sort: "asc", nulls: "last" } },
            { priority: { priority_index: "asc" } },
            { uniqueIndex: "asc" },
          ],
          take: MAX_RUNTIME_QUEUE_ITEMS,
          select: {
            ticketNumber: true,
            uniqueIndex: true,
            title: true,
            section: true,
            projectId: true,
            dueDate: true,
            project: { select: { name: true, title: true } },
            priority: { select: { Priority_Value: true, priority_index: true } },
          },
        })
      : [];
  const inferredQueue: AgentRuntimeQueueItem[] = runtimeIsCurrent
    ? []
    : inferredTasks
        .map((task) => ({
          ticket: task.ticketNumber ?? `Task ${task.uniqueIndex}`,
          title: task.title,
          url: `/detail/project-${task.projectId}/${task.uniqueIndex}`,
          boardId: task.projectId,
          boardName: task.project.title ?? task.project.name,
          section: task.section,
          state: working?.ticket === task.ticketNumber ? "running" : "pending",
          reason: "assignment",
          priority: task.priority?.Priority_Value ?? null,
          dueAt: task.dueDate?.toISOString() ?? null,
          startedAt:
            working?.ticket === task.ticketNumber ? working.since : null,
        }));
  const operations = selectAgentOperationsQueue({
    snapshot: runtimeSnapshot,
    inferredQueue,
    health: runtimeHealth,
    enabled: !agent.revokedAt,
  });

  return NextResponse.json({
    success: true,
    agent: {
      ...agentFields,
      slug: resolved?.slug ?? agent.id,
      lastPostedAt: lastPosted._max.createdAt?.toISOString() ?? null,
      working: working ?? null,
      hasMcpToken: Boolean(mcpTokenJti),
      boards: members.map(({ project }) => ({
        id: project.id,
        name: project.title ?? project.name,
        teamId: project.team?.id ?? null,
        teamName: project.team?.title ?? null,
      })),
      boardAccess: buildAgentBoardAccess(
        accessibleBoards.map((project) => ({
          id: project.id,
          name: project.title ?? project.name,
          teamId: project.team?.id ?? null,
          teamName: project.team?.title ?? null,
        })),
        boardIds,
        agent.crossTeamAccessGranted && agent.crossTeamHomeTeamId
          ? [agent.crossTeamHomeTeamId]
          : allMemberships.map(({ project }) => project.teamId),
      ).map((board) => crossTeamEnabled && !board.member ? {
        ...board,
        canChange: eligibleBoardIds.has(board.id),
        unavailableReason: eligibleBoardIds.has(board.id)
          ? null
          : board.unavailableReason ?? "Agent cannot join this board",
      } : board),
      postsToImportant:
        (permissions as AgentScopes | null)?.postsToImportant !== false,
      createdAt: agent.createdAt.toISOString(),
      revokedAt: agent.revokedAt ? agent.revokedAt.toISOString() : null,
      archivedAt: agent.archivedAt ? agent.archivedAt.toISOString() : null,
      heartbeatAt: agent.heartbeatAt ? agent.heartbeatAt.toISOString() : null,
      operations: {
        source: operations.source,
        health: runtimeHealth,
        snapshot: runtimeSnapshot,
        queue: operations.queue,
        sourceBreakdown,
        counts: {
          sourceTotal,
          eligiblePool,
          workerQueue:
            operations.source === "runtime"
              ? operations.queue.length
              : inferredQueue.length,
          assigned: assignedCount,
          unowned: unownedCount,
          specialistOwned: specialistOwnedCount,
          processedUnowned: processedUnownedCount,
          directMentions:
            operations.source === "runtime"
              ? operations.queue.filter(
                  (item) => item.reason === "direct_mention",
                ).length
              : 0,
        },
      },
    },
  });
}

export async function PATCH(
  request: NextRequest,
  props: { params: Promise<{ agentId: string }> },
) {
  return withAgentScopeRequest(request, () => patchAgent(request, props));
}

async function patchAgent(
  request: NextRequest,
  props: { params: Promise<{ agentId: string }> },
) {
  const params = await props.params;
  const user = await getCurrentUser(request);
  if (!user?.id) {
    return NextResponse.json(
      { success: false, error: "Unauthorized" },
      { status: 401 },
    );
  }

  let body: {
    displayName?: unknown;
    photoURL?: unknown;
    postsToImportant?: unknown;
    prompt?: unknown;
    modelOptionId?: unknown;
    revoke?: unknown;
    revoked?: unknown;
    archived?: unknown;
    visibility?: unknown;
    role?: unknown;
    teamId?: unknown;
  };

  try {
    body = await request.json();
  } catch {
    return NextResponse.json(
      { success: false, error: "Invalid JSON" },
      { status: 400 },
    );
  }
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return NextResponse.json(
      { success: false, error: "Invalid JSON" },
      { status: 400 },
    );
  }

  if (body.role !== undefined || body.teamId !== undefined) {
    if (user.agentId) {
      return NextResponse.json(
        { success: false, error: "Agent tokens cannot change agent roles" },
        { status: 403 },
      );
    }
    if (
      (body.role !== "read" && body.role !== "write" && body.role !== "admin") ||
      typeof body.teamId !== "string" || !body.teamId.trim() ||
      Object.keys(body).some((key) => key !== "role" && key !== "teamId")
    ) {
      return NextResponse.json(
        { success: false, error: "A valid role and teamId are required" },
        { status: 400 },
      );
    }
    const result = await changeTeamAgentRole(
      user.id, body.teamId.trim(), params.agentId, body.role,
    );
    if (!result.ok) {
      return NextResponse.json(
        { success: false, error: result.error },
        { status: result.status },
      );
    }
    return NextResponse.json({ success: true, agent: result.agent });
  }

  const ref = params.agentId.trim();
  let existing = looksLikeAgentId(ref) && ref === ref.toLowerCase()
    ? await prisma.agent.findFirst({ where: { id: ref, userId: user.id } })
    : null;
  if (!existing) {
    const resolved = await resolveAgent(user.id, params.agentId);
    existing = resolved
      ? await prisma.agent.findFirst({ where: { id: resolved.id, userId: user.id } })
      : null;
  }

  if (!existing) {
    return NextResponse.json(
      { success: false, error: "Agent does not exist" },
      { status: 404 },
    );
  }

  if (body.visibility !== undefined) {
    if (!isVisibilityOnlyBody(body)) {
      return NextResponse.json(
        { success: false, error: "Invalid visibility" },
        { status: 400 },
      );
    }
    const result = await setOwnedAgentVisibility(
      existing.id,
      user.id,
      body.visibility,
    );
    if (!result.ok) {
      return NextResponse.json(
        { success: false, error: result.error },
        { status: result.status },
      );
    }
    return NextResponse.json({
      success: true,
      agent: { id: existing.id, visibility: result.visibility },
      ...(result.warning ? { warning: result.warning } : {}),
    });
  }

  if (body.revoke === true || typeof body.revoked === "boolean") {
    const revokedAt =
      typeof body.revoked === "boolean"
        ? body.revoked
          ? (existing.revokedAt ?? new Date())
          : null
        : existing.revokedAt
          ? null
          : new Date();
    const isReEnabling = Boolean(existing.revokedAt) && revokedAt === null;
    let reenabledToken: string | null = null;
    const clearRuntimeBestEffort = async () => {
      try {
        await clearAgentRuntimeSnapshot(existing.id);
      } catch (error) {
        console.warn("[Agent runtime] Snapshot invalidation failed:", error);
      }
    };
    if (isReEnabling && existing.runtimeType === "EXTERNAL") {
      const owner = await prisma.user.findUnique({
        where: { id: user.id },
        select: { email: true },
      });
      if (!owner) {
        return NextResponse.json(
          { success: false, error: "User not found" },
          { status: 404 },
        );
      }
      let teamScope
      try {
        teamScope = await resolveAgentTeamScope(user.id, existing)
      } catch {
        return NextResponse.json({ success: false, error: "Agent team grant is no longer valid" }, { status: 403 })
      }
      reenabledToken = createMcpToken(
        user.id,
        owner.email,
        undefined,
        existing.id,
        teamScope ?? undefined,
      );
    }
    if (isReEnabling) {
      await clearRuntimeBestEffort();
      const transition = await prisma.agent.updateMany({
        where: {
          id: existing.id,
          userId: user.id,
          revokedAt: { not: null },
        },
        data: {
          revokedAt: null,
          ...agentTokenCredentialFields(reenabledToken),
          mcpTokenExpiresAt: null,
          runtimeGeneration: { increment: 1 },
        },
      });
      if (transition.count === 0) {
        const current = await prisma.agent.findFirst({
          where: { id: existing.id, userId: user.id },
          select: {
            id: true,
            displayName: true,
            photoURL: true,
            revokedAt: true,
            mcpTokenJti: true,
          },
        });
        if (!current) {
          return NextResponse.json(
            { success: false, error: "Agent does not exist" },
            { status: 404 },
          );
        }
        const { mcpTokenJti, ...agentFields } = current;
        return NextResponse.json({
          success: true,
          agent: { ...agentFields, hasToken: Boolean(mcpTokenJti) },
        });
      }
    } else if (revokedAt) {
      await prisma.$transaction(async (tx) => {
        await tx.agent.update({
          where: { id: existing.id },
          data: {
            revokedAt,
            ...agentTokenCredentialFields(null),
            mcpTokenExpiresAt: null,
            runtimeGeneration: { increment: 1 },
          },
        });
        await releaseRevokedAgentWork(tx, existing.id, user.id);
      });
      await clearRuntimeBestEffort();
    }

    const agent = await prisma.agent.findUniqueOrThrow({
      where: { id: existing.id },
      select: {
        id: true,
        displayName: true,
        photoURL: true,
        revokedAt: true,
        mcpTokenHash: true,
        mcpTokenJti: true,
      },
    });
    const { mcpTokenHash, mcpTokenJti, ...agentFields } = agent;
    const tokenToReveal =
      isReEnabling &&
      reenabledToken &&
      agent.revokedAt === null &&
      agentTokenMatchesStored(reenabledToken, { mcpTokenHash })
        ? reenabledToken
        : null;
    return NextResponse.json({
      success: true,
      agent: { ...agentFields, hasToken: Boolean(mcpTokenJti) },
      ...(tokenToReveal ? { token: tokenToReveal } : {}),
    });
  }

  const data: {
    displayName?: string;
    photoURL?: string | null;
    prompt?: string | null;
    modelOptionId?: string | null;
    archivedAt?: Date | null;
  } = {};
  if (body.archived !== undefined) {
    if (typeof body.archived !== "boolean") {
      return NextResponse.json(
        { success: false, error: "Invalid archived" },
        { status: 400 },
      );
    }
    data.archivedAt = body.archived ? (existing.archivedAt ?? new Date()) : null;
  }
  if (typeof body.displayName === "string") {
    const d = body.displayName.trim();
    if (!d || d.length > 200) {
      return NextResponse.json(
        { success: false, error: "Invalid displayName" },
        { status: 400 },
      );
    }
    data.displayName = d;
  }
  if (body.photoURL === null) {
    data.photoURL = null;
  } else if (
    typeof body.photoURL === "string" &&
    body.photoURL.trim().length > 0
  ) {
    data.photoURL = body.photoURL.trim();
  }
  if (body.prompt !== undefined) {
    if (existing.runtimeType !== "NATIVE") {
      return NextResponse.json(
        { success: false, error: "Only native agents accept instructions" },
        { status: 400 },
      );
    }
    if (body.prompt === null) {
      data.prompt = null;
    } else if (typeof body.prompt === "string") {
      const p = body.prompt.trim();
      if (p.length > 8000) {
        return NextResponse.json(
          {
            success: false,
            error: "Instructions are too long (max 8000 chars)",
          },
          { status: 400 },
        );
      }
      data.prompt = p.length > 0 ? p : null;
    } else {
      return NextResponse.json(
        { success: false, error: "Invalid prompt" },
        { status: 400 },
      );
    }
  }
  if (body.modelOptionId !== undefined) {
    if (existing.runtimeType !== "NATIVE") {
      return NextResponse.json(
        { success: false, error: "Only native agents run on a pinned model" },
        { status: 400 },
      );
    }
    if (body.modelOptionId === null) {
      data.modelOptionId = null;
    } else if (
      typeof body.modelOptionId === "string" &&
      getAiModelOptionById(body.modelOptionId) &&
      !UNPINNABLE_MODEL_OPTION_IDS.has(body.modelOptionId)
    ) {
      data.modelOptionId = body.modelOptionId;
    } else {
      return NextResponse.json(
        { success: false, error: "Unknown model" },
        { status: 400 },
      );
    }
  }
  if (body.postsToImportant !== undefined) {
    if (typeof body.postsToImportant !== "boolean") {
      return NextResponse.json(
        { success: false, error: "Invalid postsToImportant" },
        { status: 400 },
      );
    }
  }

  if (Object.keys(data).length === 0 && body.postsToImportant === undefined) {
    return NextResponse.json(
      { success: false, error: "No valid fields to update" },
      { status: 400 },
    );
  }

  const update = {
    where: { id: existing.id },
    data,
    select: {
      id: true,
      displayName: true,
      visibility: true,
      photoURL: true,
      createdAt: true,
      revokedAt: true,
      archivedAt: true,
      permissions: true,
      runtimeType: true,
      prompt: true,
      modelOptionId: true,
      heartbeatAt: true,
    },
  } as const;
  const agent = typeof body.postsToImportant === "boolean"
    ? await prisma.$transaction(async (tx) => {
        await tx.$executeRaw`
          UPDATE "Agent"
          SET "permissions" = (CASE WHEN jsonb_typeof("permissions") = 'object' THEN "permissions" ELSE '{}'::jsonb END) || jsonb_build_object('postsToImportant', ${body.postsToImportant}::boolean)
          WHERE "id" = ${existing.id}
        `;
        return tx.agent.update(update);
      })
    : await prisma.agent.update(update);

  const { permissions, ...agentFields } = agent;
  const slugs = await ownedAgentSlugs(user.id);
  return NextResponse.json({
    success: true,
    agent: {
      ...agentFields,
      slug: slugs.get(agent.id) ?? agent.id,
      archivedAt: agent.archivedAt ? agent.archivedAt.toISOString() : null,
      postsToImportant:
        (permissions as AgentScopes | null)?.postsToImportant !== false,
    },
  });
}

export async function DELETE(
  request: NextRequest,
  props: { params: Promise<{ agentId: string }> },
) {
  const params = await props.params;
  const user = await getCurrentUser(request);
  if (!user?.id) {
    return NextResponse.json(
      { success: false, error: "Unauthorized" },
      { status: 401 },
    );
  }

  const resolved = await resolveAgent(user.id, params.agentId);
  const deleted = resolved
    ? await deleteOwnedAgent(
        prisma as unknown as AgentManagementDatabase,
        user.id,
        resolved.id,
        clearAgentRuntimeSnapshot,
      )
    : null;
  if (!deleted) {
    return NextResponse.json(
      { success: false, error: "Agent does not exist" },
      { status: 404 },
    );
  }

  return NextResponse.json({
    success: true,
    agent: { id: deleted.id },
    cleanup: {
      board_memberships: deleted.deleted_board_memberships,
      task_assignments: deleted.deleted_task_assignments,
      comment_tombstones: deleted.comment_tombstones,
    },
  });
}

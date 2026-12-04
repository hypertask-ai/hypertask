import { enqueueBoardCreated, processAnalyticsIntentSoon } from "@/lib/telemetry/savedWork";
import { LogType, Prisma, Status } from "@prisma/client";
import createLog from "../logs/createLog";
import { CreateLogInput } from "@/models/model";

import prisma from "@/lib/prisma";
import { assertBoardRoom, isPlanLimitReachedError, planLimitResponse } from "@/lib/planLimits";
import { normalizeProjectPrefix, suggestProjectPrefix } from "@/lib/projectPrefix";
import { HTPR_6868_TICKET_PREFIX_FLAG, isFeatureEnabled } from "@/lib/flags";
import { buildDefaultTitle } from "@/utils/helperFunctions/Views/ViewsHelperFunctions";
import { defaultFilterSettings } from "@/utils/helperFunctions/Views/FilterHelperFunctions";
import { FREE_BOARD_LIMIT_MESSAGE, isBoardLimitReached } from "./boardQuota";


export function starterBoardSections() {
  return {
    create: [
      { section_title: "Todo", ranking: "A0100" },
      { section_title: "Doing", ranking: "A0200" },
      { section_title: "Done", ranking: "A0300" },
    ],
  };
}

const create = async (userId: number, title: string, teamId: string, googleAccountId: string, ticketPrefix?: unknown) => {
  try {
    if (!userId || !title || !teamId || !googleAccountId) {


      return ({
        status: 400,
        json: { message: "Required information missing" }
      })
    }
    const user = await prisma.user.findUnique({
      where: {
        id: userId
      }
    })
    if (!user) {
      return ({
        status: 400,
        json: { message: "User not found" }
      })
    }

    const team = await prisma.team.findFirst({
      where: {
        id: teamId,
        OR: [
          ...(user.accountId ? [{ googleAccountId: user.accountId }] : []),
          { googleAccount: { is: { userId } } },
          { members: { some: { userId, status: "Accepted" } } },
        ],
      },
      select: { googleAccountId: true },
    })
    if (!team) {
      return ({
        status: 403,
        json: { message: "You cannot create boards in this team" }
      })
    }

    if (await isBoardLimitReached(userId)) {
      return ({
        status: 403,
        json: { message: FREE_BOARD_LIMIT_MESSAGE }
      })
    }

    let projectCount = Date.now()
    let project : any = undefined

    const hasPrefix = ticketPrefix !== undefined;
    if (hasPrefix && !(await isFeatureEnabled(HTPR_6868_TICKET_PREFIX_FLAG, userId))) {
      return { status: 403, json: { message: "Custom ticket prefixes are not enabled" } };
    }
    const prefix = hasPrefix ? normalizeProjectPrefix(ticketPrefix) : undefined;
    const committed = await prisma.$transaction(async (tx) => {
      await assertBoardRoom(tx, { kind: "team", teamId }, 1, { actorUserId: userId, entryPoint: "projects.create" });
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${teamId}))`;
      if (prefix && await tx.project.findFirst({
        where: { teamId, OR: [
          { uniqueIdentifier: { equals: prefix, mode: "insensitive" }, status: { not: "Deleted" } },
          { prefixAliases: { some: { prefix: { equals: prefix, mode: "insensitive" } } } },
        ] },
        select: { id: true },
      })) {
        throw new Error("Ticket prefix is already used by another board in this team");
      }
      const created = await tx.project.create({
        data: {
          ownerId: userId,
          uniqueIdentifier: prefix,
          name: `project-${projectCount + 1}`,
          title: title,
          teamId: teamId,
          googleAccountId: team.googleAccountId,
          section: {
            create: [
              { section_title: "Todo", ranking: "A0100" },
              { section_title: "Doing", ranking: "A0200" },
              { section_title: "Done", ranking: "A0300" },
            ],
          },
        },
      });
      const analyticsKey = await enqueueBoardCreated(tx, created.id, "manual", { userId });
      return { project: created, analyticsKey };
    });

    project = committed.project;
    processAnalyticsIntentSoon(committed.analyticsKey);

    project = await prisma.project.update({
      where: { id: project.id },
      data: { name: `project-${project.id}` },
      include: {
        owner: true,
        team: {
          select: {
            title: true,
            stripe_customer_id: true,
            activeSubscriptionPlanId: true,
            compedUntil: true,
            compedPlan: true,
            subscriptionPlan: { select: { priceId: true } },
          },
        },
        tasks: {
          include: {
            assignees: {
              include: {
                user: true,
              },
            },
          },
        },
        section: true,
      },
    });
    createProjectViewAndCreateDefault({projectId:project.id, userId})
    if (!hasPrefix) {
      project.uniqueIdentifier = await updateUniqueIdentifier(teamId, title, project.id);
    }

    const createLogBody: CreateLogInput = {
      log: `${project.owner.displayName} created a board "${project.title}" in team "${project.team?.title}"`,
      type: LogType.Board,
      status: Status.Normal,
      LoggedById: userId
    }
    createLog(createLogBody)

    return ({
      status: 200,
      json: project
    })
  } catch (error) {
    if (isPlanLimitReachedError(error)) {
      const refusal = planLimitResponse(error);
      return { status: refusal.status, json: refusal.body };
    }
    console.log(error);
    return ({
      status: 400,
      json: { message: error instanceof Error ? error.message : "Unable to create board" }
    })
  }

};

export default create;

export async function createProjectViewAndCreateDefault(
  {
    userId,
    projectId
  }: {
    userId: number,
    projectId: number
  },
  transaction?: Prisma.TransactionClient,
) {
  const db = transaction ?? prisma;
  const project_view = await db.project_View.upsert({
    create: {
      projectId
    },
    update: {
    },
    where: {
      projectId
    },
    include:{
      project:{
        include:{
          section:{
            where:{
              deleted:false
            }
          }
        }
      }
    }
  })

  if (!project_view.default_view_id){
    console.log("🚀 ~ project_view had no default view, hence adding one")
    const currentDate= new Date()
    const view = await db.view.create({
      data: {
        title: buildDefaultTitle(projectId),
        project_view_id: project_view.id,
        userId,
        board_sorting_mode: "Manual",
        board_filters: {
          addedFilters: [],
          matchFilters: defaultFilterSettings.matchFilters,
        },
        board_columns_view: project_view.project.section,
        visibility:"Public",
        lastUsedAt: currentDate
      }
    })

    const lastviewused = await db.view_Last_Used.upsert({
      create:{
          userId:userId,
          viewId:view.id,
          lastUsedAt:currentDate
      },
      update:{
          lastUsedAt:currentDate
      },
      where:{
          user_view_last_used:{
              userId:userId,
              viewId:view.id,
          }
      }
  })

    await db.project_View.update({
      where:{
        projectId
      },
      data:{
        default_view_id:view.id
      }
    })
    console.log("🚀 ~ created === view:", view.title)

  }

  
}

export async function updateUniqueIdentifier(teamId: string, title: string, projectId: number, transaction?: Prisma.TransactionClient): Promise<string> {
  const base = suggestProjectPrefix(title);
  const update = async (tx: Prisma.TransactionClient) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${teamId}))`;

    let candidate = base;
    let clash = await tx.project.findFirst({
      where: { teamId, id: { not: projectId }, OR: [
        { uniqueIdentifier: { equals: candidate, mode: "insensitive" }, status: { not: "Deleted" } },
        { prefixAliases: { some: { prefix: { equals: candidate, mode: "insensitive" } } } },
      ] },
    });
    for (let i = 1; clash; i++) {
      const suffix = String(i);
      if (suffix.length >= 5) {
        throw new Error("Could not assign unique project identifier");
      }
      candidate = `${base.slice(0, 5 - suffix.length)}${suffix}`;
      clash = await tx.project.findFirst({
        where: { teamId, id: { not: projectId }, OR: [
          { uniqueIdentifier: { equals: candidate, mode: "insensitive" }, status: { not: "Deleted" } },
          { prefixAliases: { some: { prefix: { equals: candidate, mode: "insensitive" } } } },
        ] },
      });
    }

    await tx.project.update({
      where: { id: projectId },
      data: { uniqueIdentifier: candidate },
    });
    return candidate;
  };
  return transaction ? update(transaction) : prisma.$transaction(update);
}

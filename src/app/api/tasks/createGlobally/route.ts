import { NextResponse } from "next/server";
import { z } from "zod";
import { withAgentScopeRequest } from "@/lib/auth/agentScope";
import generateRank from "@/utils/generateRank";
import prisma from "@/lib/prisma";
import { logPersonal } from "@/utils/controllers/logs/quietPersonalLog";
import { getDesktopCliTokenUser, logDesktopCliAuthorization } from "@/lib/auth/desktopCliTokenUser";
import { getSessionUser, type SessionUser } from "@/lib/auth/getSessionUser";
import { taskWriteAccessWhere } from "@/utils/controllers/projects/getAllIncludes";
import { appTaskWriteHandlers } from "@/lib/api/task-writes/appRoute";
import { taskReadQuery } from "@/lib/api/task-writes/read-query";

export const runtime = "nodejs";

const queryValue = z.union([z.string(), z.array(z.string())]).optional();
const defaultsQuerySchema = z.object({
  projectId: queryValue,
  sectionId: queryValue,
  position: queryValue,
});

const loadDefaults = async (request: Request): Promise<NextResponse> => {
  const requestStartedAt = performance.now();
  let session: SessionUser | null = null;
  let status = 200;
  const reply = (body: unknown, responseStatus: number, headers?: HeadersInit) => {
    status = responseStatus;
    return NextResponse.json(body, { status, headers });
  };
  try {
    const { sectionId, projectId, position } = defaultsQuerySchema.parse(taskReadQuery(request));

    if (!projectId)
      return reply({ message: "Missing project Id!" }, 400);
    let ranking;
    const project_id = Number(projectId);
    if (!Number.isInteger(project_id) || project_id <= 0) {
      return reply({ message: "Invalid project id" }, 400);
    }
    const { headers } = request;
    session = (await getSessionUser(headers)) ?? (await getDesktopCliTokenUser(headers, "task-defaults"));
    if (!session) return reply({ message: "Unauthorized" }, 401);

    const requestedSectionId = Number(sectionId);
    const hasRequestedSection =
      Number.isInteger(requestedSectionId) &&
      requestedSectionId > 0 &&
      requestedSectionId <= 2147483647;
    const rankingDirection = position === "top" ? "asc" : "desc";
    const [authorizedProject, requestedSectionTask] = await Promise.all([
      prisma.project.findFirst({
        relationLoadStrategy: "join",
        where: {
          id: project_id,
          status: "Normal",
          ...taskWriteAccessWhere(session.userId, null),
          AND: [taskWriteAccessWhere(session.userId, session.agentId, session.teamScope)],
        },
        select: {
          id: true,
          section: {
            where: { visibility: true, deleted: false },
            orderBy: { ranking: "asc" },
            select: { id: true, section_title: true },
          },
        },
      }),
      hasRequestedSection
        ? prisma.task.findFirst({
            where: {
              sectionId: requestedSectionId,
              projectId: project_id,
              status: "Normal",
              project: taskWriteAccessWhere(session.userId, session.agentId, session.teamScope),
            },
            orderBy: { ranking: rankingDirection },
            select: { id: true, ranking: true },
          })
        : null,
    ]);
    if (!authorizedProject) {
      return reply({ message: "Forbidden" }, 403);
    }

    const activeSections = authorizedProject.section;
    const section =
      (hasRequestedSection
        ? activeSections.find((candidate) => candidate.id === requestedSectionId)
        : undefined) ?? activeSections[0];
    if (!section) {
      return reply({ message: "No active section found" }, 404);
    }
    console.log("🚀 ~ consthandler:NextApiHandler= ~ section:", section);
    const task =
      hasRequestedSection && section.id === requestedSectionId
        ? requestedSectionTask
        : await prisma.task.findFirst({
            where: {
              sectionId: section.id,
              projectId: project_id,
              status: "Normal",
              project: taskWriteAccessWhere(session.userId, session.agentId, session.teamScope),
            },
            orderBy: { ranking: rankingDirection },
            select: { id: true, ranking: true },
          });
    await logPersonal(session.userId, "task defaults", { taskId: task?.id ?? null }, task);

    if (position === "bottom") {
      ranking = generateRank(task ? task.ranking : undefined, undefined);
    } else {
      ranking = generateRank(undefined, task ? task.ranking : undefined);
    }
    console.log("🚀 ~ consthandler:NextApiHandler= ~ ranking:", ranking);
    const body = {
      section: section.section_title,
      ranking,
      sectionId: section.id,
    };
    console.log("🚀 ~ consthandler:NextApiHandler= ~ body:", body);
    return reply(body, 200, {
      "Server-Timing": `total;dur=${(performance.now() - requestStartedAt).toFixed(1)}`,
    });
  } catch (error) {
    console.log("🚀 ~ consthandler:NextApiHandler= ~ error:", error);
    return reply({ message: "Could not load task defaults" }, 500);
  } finally {
    logDesktopCliAuthorization(session, "task-defaults", status);
  }
};

export const GET = (request: Request) =>
  withAgentScopeRequest(request, () => loadDefaults(request));

export const { HEAD, POST, PUT, PATCH, DELETE, OPTIONS } = appTaskWriteHandlers({
  POST: async () => (await import("@/lib/api/task-writes/create-global")).POST,
});

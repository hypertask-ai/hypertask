import { withAgentScopeRequest } from "@/lib/auth/agentScope";
import { projectContentAccessWhere } from "@/utils/controllers/projects/getAllIncludes";
import { reportError } from "@/lib/errors/reportError";
import { NextApiHandler, NextApiRequest, NextApiResponse } from "next";
import { httpStatusConfig } from "@/lib/configs/http-status.config";
import prisma from "@/lib/prisma";
import type { AgentMentionItem } from "@/models/model";
import { getBoardAgentMembers } from "@/utils/controllers/agents/boardMembers";
import { turbopufferFetchMentionTasks } from "@/utils/controllers/search/document";
import { getSessionUser } from "@/lib/auth/getSessionUser";
import { selectMentionAgents } from "@/utils/helperFunctions/mentionSearch";
import { reportAiRequestError } from "@/app/api/ai/_lib/aiErrorReport";

const handler: NextApiHandler = async (
  req: NextApiRequest,
  res: NextApiResponse
) => {
  if (req.method === "GET") {
    try {
      const query = req.query;
      const { param, projectId } = query;
      const session = await getSessionUser(new Headers(req.headers as Record<string, string>));
      const userId = session?.userId;
      const actingAgentId = session?.agentId;
      if (!userId) return res.status(401).json({ message: "Unauthorized" });
      if (!param)
        return res
          .status(400)
          .json({ message: httpStatusConfig.statusCodes[400].userMessage });

      const projectIds = await fetchidlist(userId, actingAgentId);
      if (projectIds.length === 0) {
        return res
          .status(400)
          .json({ message: httpStatusConfig.statusCodes[400].userMessage });
      }
      const ownerMembersPromise = prisma.project.findFirst({
        relationLoadStrategy: "join",
        where: {
          id: {
            in: projectIds,
          },
          status: "Normal",
          AND: [projectContentAccessWhere(userId, actingAgentId)],
        },
        select: {
          owner: { select: { id: true, displayName: true } },
          members: {
            select: {
              user: { select: { id: true, displayName: true } },
            },
          },
        },
      });

      const proccessedParam = cleanQuery(param as string);
      const wordsInQuery = getQueryWords(proccessedParam);
      const parsedProjectId =
        typeof projectId === "string" ? parseInt(projectId, 10) : null;
      const boardAgentRowsPromise =
        parsedProjectId && projectIds.includes(parsedProjectId)
          ? getBoardAgentMembers(parsedProjectId, userId)
          : Promise.resolve([]);

      if (proccessedParam == "all") {
        const projectsPromise = prisma.project.findMany({
          take: 5,
          where: {
            id: {
              in: projectIds,
            },
            AND: [projectContentAccessWhere(userId, actingAgentId)],
          },
          select: { id: true, title: true, uniqueIdentifier: true },
        });

        const taskPromise = prisma.task.findMany({
          take: 5,
          where: {
            projectId: {
              in: projectIds,
            },
            project: projectContentAccessWhere(userId, actingAgentId),
            deletedAt: null,
            updatedAt: {
              not: null,
            },
          },
          orderBy: {
            updatedAt: "desc",
          },
          select: { id: true, title: true, uniqueIndex: true, projectId: true, ticketNumber: true, status: true },
        });

        const [owner_members, boardAgentRows, projects, task] = await Promise.all([ownerMembersPromise, boardAgentRowsPromise, projectsPromise, taskPromise]);
        const updatedAgents: AgentMentionItem[] = selectMentionAgents(
          boardAgentRows.map((row) => row.agent),
          proccessedParam,
        ).map((agent) => ({
          id: agent.id,
          name: agent.displayName,
          photoURL: agent.photoURL,
          type: "agent",
        }));

        const members_array: any[] | undefined = owner_members?.members.map(
          (item) => item.user
        );
        let combinedArray: any[] = [];
        if (members_array && owner_members) {
          combinedArray = [owner_members?.owner, ...members_array].filter(
            Boolean
          );
        } else {
          combinedArray = [owner_members?.owner].filter(Boolean);
        }

        const slicedarray = combinedArray?.slice(0, 5);
        const newArray = slicedarray?.map((item) => ({
          id: item?.id,
          name: item?.displayName,
          type: "name",
        }));

        const updatedtask = task?.map((item: any) => ({
          id: item?.id,
          name: item?.title,
          type: "task",
          index: item.uniqueIndex,
          project_id: item?.projectId,
          ticketNumber: item?.ticketNumber,
          status: item?.status,
        }));

        const updatedProjects = projects?.map((item: any) => ({
          id: item?.id,
          name: item?.title,
          type: "project",
          identifier: (item?.uniqueIdentifier ?? "").toString().toUpperCase(),
        }));

        return res.status(200).json([
          {
            name: "Boards",
            type: "projectHeading",
            count: updatedProjects.length,
          },
          ...updatedProjects,
          { name: "Tasks", type: "taskHeading", count: updatedtask.length },
          ...updatedtask,
          { name: "Agents", type: "agentHeading", count: updatedAgents.length },
          ...updatedAgents,
          { name: "People", type: "peopleHeading", count: newArray.length },
          ...newArray,
        ]);
      } else {
        const updatedtaskPromise = turbopufferFetchMentionTasks(
          param as string,
          projectIds,
          projectId ? parseInt(projectId as string, 10) : null
        );

        const projectsPromise = prisma.project.findMany({
          take: 5,
          where: {
            id: {
              in: projectIds,
            },
            AND: [projectContentAccessWhere(userId, actingAgentId)],
            OR: [
              {
                uniqueIdentifier: {
                  contains: (param as string).toLowerCase(),
                  mode: "insensitive",
                },
              },
              {
                title: {
                  contains: proccessedParam.toLowerCase(),
                  mode: "insensitive",
                },
              },
              {
                title: {
                  contains: (param as string).toLowerCase(),
                  mode: "insensitive",
                },
              },
              {
                AND: wordsInQuery.map((word) => ({
                  title: {
                    contains: word.toLowerCase(),
                    mode: "insensitive",
                  },
                })),
              },
            ],
          },
          select: { id: true, title: true, uniqueIdentifier: true, status: true },
        });

        const [owner_members, boardAgentRows, updatedtask, projects] = await Promise.all([ownerMembersPromise, boardAgentRowsPromise, updatedtaskPromise, projectsPromise]);
        const updatedAgents: AgentMentionItem[] = selectMentionAgents(
          boardAgentRows.map((row) => row.agent),
          proccessedParam,
        ).map((agent) => ({
          id: agent.id,
          name: agent.displayName,
          photoURL: agent.photoURL,
          type: "agent",
        }));

        const members_array: any[] | undefined = owner_members?.members.map(
          (item) => item.user
        );
        let combinedArray: any[] = [];
        if (members_array && owner_members) {
          combinedArray = [owner_members?.owner, ...members_array].filter(
            Boolean
          );
        } else {
          combinedArray = [owner_members?.owner].filter(Boolean);
        }

        const filteredData = combinedArray.filter((item) =>
          item.displayName.toLowerCase().includes(proccessedParam.toLowerCase())
        );
        const firstFiveResults = filteredData.slice(0, 5);
        let newArray =
          firstFiveResults &&
          firstFiveResults?.map((item) => ({
            id: item?.id,
            name: item?.displayName,
            type: "name",
          }));

        const updatedProjects = projects?.map((item: any) => ({
          id: item?.id,
          name: item?.title,
          type: "project",
          identifier: (item?.uniqueIdentifier ?? "").toString().toUpperCase(),
          status: item.status,
        }));

        return res.status(200).json([
          {
            name: "Boards",
            type: "projectHeading",
            count: updatedProjects.length,
          },
          { name: "Tasks", type: "taskHeading", count: updatedtask.length },
          ...updatedtask,
          ...updatedProjects,
          { name: "Agents", type: "agentHeading", count: updatedAgents.length },
          ...updatedAgents,
          { name: "People", type: "peopleHeading", count: newArray.length },
          ...newArray,
        ]);
      }
    } catch (error) {
      await reportAiRequestError({
        url: "/api/ai/chat/mention",
        stage: "mention-search",
        error,
        });
      console.log("🤔 ~ TaskSearchByParams ERROR:", error);
      return res
        .status(500)
        .json({ message: httpStatusConfig.statusCodes[500].userMessage });
    }
  } else {
    return res
      .status(405)
      .json({ message: httpStatusConfig.statusCodes[405].userMessage });
  }
};

const fetchidlist = async (userId: number, actingAgentId?: string) => {
  try {
    if (userId) {
      const projectid = await prisma.project.findMany({
        where: {
          AND: [
            projectContentAccessWhere(userId),
            projectContentAccessWhere(userId, actingAgentId),
          ],
        },
        select: {
          id: true,
        },
      });
      const valuesArray = projectid.map((obj: any) => Object.values(obj));
      return valuesArray.flat() as number[];
    }
    return [];
  } catch (error) {
    await reportAiRequestError({
      url: "/api/ai/chat/mention",
      stage: "project-lookup",
      error,
      });
    console.log("r🤔 ~ fetchidlist ~ error:", error);
    return [];
  }
};

function cleanQuery(query: string) {
  return query.replace(/[^a-zA-Z0-9\s]/g, "");
}

function getQueryWords(cleanedQuery: string) {
  return cleanedQuery.split(/\s+/).filter((word) => word.length > 0);
}

export default ((req, res) => withAgentScopeRequest(req, () => handler(req, res))) satisfies NextApiHandler;

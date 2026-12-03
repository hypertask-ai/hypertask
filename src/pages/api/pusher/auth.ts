import { withAgentScopeRequest } from "@/lib/auth/agentScope";
import { getProjectWhere } from "@/utils/controllers/projects/getAllIncludes";
import type { NextApiRequest, NextApiResponse } from "next";
import { validateProjectAccess } from "@/lib/mcp/tasks/services";
import { getRealtimeServer } from "@/lib/realtime/server";
import { MAX_BATCH_CHANNELS, featureFlagsChannel } from "@/lib/realtime/shared";
import { getSessionUser } from "@/lib/auth/getSessionUser";
import { isFeatureEnabled } from "@/lib/flags";
import { HTPR_9937_BATCH_REALTIME_ZERO_DUPS_FLAG } from "@/lib/flags/keys";
import prisma from "@/lib/prisma";

type AccessCaches = { project: (projectId: number) => Promise<boolean>; taskProject: (taskId: number) => Promise<number | null> };

function memo<T>(load: (key: number) => Promise<T>) {
  const cache = new Map<number, Promise<T>>();
  return (key: number) => {
    const cached = cache.get(key);
    if (cached) return cached;
    const created = load(key);
    cache.set(key, created);
    return created;
  };
}

function createAccessCaches(userId: number, actingAgentId: string | null): AccessCaches {
  return {
    project: memo(async (projectId) => !(await validateProjectAccess(projectId, userId, actingAgentId)).error),
    taskProject: memo(async (taskId) => {
      const task = await prisma.task.findUnique({
        where: { id: taskId, project: getProjectWhere(userId, actingAgentId) },
        select: { projectId: true },
      });
      return task?.projectId ?? null;
    }),
  };
}

async function userMayAccess(
  channel: string,
  userId: number,
  caches: AccessCaches,
): Promise<boolean> {
  if (channel === featureFlagsChannel()) return true;
  const project = /^private-(?:time-)?project-(\d+)$/.exec(channel);
  if (project) return caches.project(Number(project[1]));
  const task = /^private-(?:time-)?task-(\d+)$/.exec(channel);
  if (task) {
    const projectId = await caches.taskProject(Number(task[1]));
    return projectId !== null && caches.project(projectId);
  }
  const user = /^private-user-(\d+)$/.exec(channel);
  return user ? Number(user[1]) === userId : false;
}

function requestedBatch(req: NextApiRequest): string[] | null {
  const names: unknown = req.body?.channel_names;
  if (!Array.isArray(names)) return null;
  const channels = names.filter(
    (name): name is string => typeof name === "string" && name.length > 0,
  );
  return channels.length > 0 ? channels : null;
}

export default async function handler(
  req: NextApiRequest,
  res: NextApiResponse
) {
  return withAgentScopeRequest(req, () => authorizeChannel(req, res));
}

async function authorizeChannel(
  req: NextApiRequest,
  res: NextApiResponse
) {
  if (req.method !== "POST") {
    return res.status(405).json({ error: "Method not allowed" });
  }

  const socketId = req.body?.socket_id as string | undefined;
  const batch = requestedBatch(req);
  const channel = req.body?.channel_name as string | undefined;
  if (!socketId || (!channel && !batch)) {
    return res.status(400).json({ error: "Missing socket_id or channel_name" });
  }

  try {
    const session = await getSessionUser(
      new Headers(req.headers as Record<string, string>)
    );
    if (!session) {
      return res.status(403).json({ error: "Not authenticated" });
    }
    const userId = session.userId;
    const actingAgentId = session.agentId ?? null;

    if (batch) {
      if (
        batch.length > MAX_BATCH_CHANNELS ||
        !(await isFeatureEnabled(HTPR_9937_BATCH_REALTIME_ZERO_DUPS_FLAG, userId))
      ) {
        return res.status(400).json({
          error: "Batched channel authorization is unavailable",
          batchUnsupported: true,
        });
      }
      const server = getRealtimeServer();
      if (!server) {
        return res.status(503).json({ error: "Realtime not configured" });
      }
      const caches = createAccessCaches(userId, actingAgentId);
      const channels = [...new Set(batch)];
      const allowed = await Promise.all(
        channels.map((name) => userMayAccess(name, userId, caches)),
      );
      const results = Object.fromEntries(
        channels.map((name, index) => [name, allowed[index] ? server.authorizeChannel(socketId, name) : { error: "No access to this channel", status: 403 }]),
      );
      return res.status(200).json({ results });
    }

    const allowed = await userMayAccess(
      channel as string,
      userId,
      createAccessCaches(userId, actingAgentId),
    );
    if (!allowed) {
      return res.status(403).json({ error: "No access to this channel" });
    }

    const server = getRealtimeServer();
    if (!server) {
      return res.status(503).json({ error: "Realtime not configured" });
    }

    const authResponse = server.authorizeChannel(socketId, channel as string);
    return res.status(200).json(authResponse);
  } catch (error) {
    console.error("[realtime] channel authorization failed", error);
    return res.status(500).json({ error: "Unable to authorize realtime channel" });
  }
}

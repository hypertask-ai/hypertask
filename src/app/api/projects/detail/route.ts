import { withAgentScopeRequest } from "@/lib/auth/agentScope";
import type { NextRequest } from "next/server";
import { z } from "zod";
import { allMethods, readJsonBody, res } from "@/lib/api/legacyRoute";

import projectDetail from "@/utils/controllers/projects/detail";

import { parseCookies } from "better-auth/cookies";
import { getSessionUser } from "@/lib/auth/getSessionUser";
import { SESSION_COOKIE, verifySession } from "@/lib/auth/session";


export const runtime = "nodejs";

const bodySchema = z.object({ projectId: z.any() }).partial();

const handler = async (req: NextRequest) => {
    if (req.method === "POST") {
        try {
            const { headers } = req;
            const sessionUser = await getSessionUser(headers);
            if (!sessionUser) return res.status(401).json({ message: "Unauthorized" });
            const cookieHeader = headers.get("cookie");
            const signed = verifySession(cookieHeader ? parseCookies(cookieHeader).get(SESSION_COOKIE) : undefined);
            const agentId = signed?.id === sessionUser.userId ? signed.agentId : undefined;
            if (new URL(req.url).searchParams.getAll("compat").join() === "htpr-6924") {
                return res.status(410).json({
                    error: "Legacy project detail has been retired",
                    replacement: "/api/projects/boardTasks"
                });
            }
            const parsed = bodySchema.safeParse(await readJsonBody(req));
            const response = await projectDetail(parsed.data?.projectId, sessionUser.userId, agentId)
            return res.status(response.status).json(response.json)
        } catch (error) {
            console.error("[projects/detail] request failed");
            return res.status(400).json({ message: JSON.stringify(error) });
        }
    } else {
        return res.status(405).json({ message: "Method not allowed" });
    }
};

export const { GET, HEAD, POST, PUT, PATCH, DELETE, OPTIONS } = allMethods((req) => withAgentScopeRequest(req, () => handler(req)));

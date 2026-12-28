import { NextResponse } from "next/server";
import { z } from "zod";
import { appTaskWriteHandlers } from "@/lib/api/task-writes/appRoute";
import type { TaskWriteRoute } from "@/lib/api/task-writes/route";
import { getSessionUser } from "@/lib/auth/getSessionUser";
import { GUEST_FORBIDDEN_MESSAGE, isGuestRequest } from "@/lib/demo/guestGuard";
import { addAgentToBoard } from "@/utils/controllers/agents/boardMembers";

export const runtime = "nodejs";

const bodySchema = z.object({
  projectId: z.unknown().optional(),
  agentId: z.unknown().optional(),
});

const reply = (message: string, status: number) => NextResponse.json({ message }, { status });

const addAgent: TaskWriteRoute = async (request) => {
  const session = await getSessionUser(request.headers);
  if (!session) return reply("Unauthorized", 401);
  if (session.agentId) return reply("Agents cannot approve board access", 403);

  try {
    if (await isGuestRequest({ cookies: request.cookies ?? {} })) return reply(GUEST_FORBIDDEN_MESSAGE, 403);

    const parsed = bodySchema.safeParse(await request.json());
    if (!parsed.success || !parsed.data.projectId || !parsed.data.agentId) return reply("Missing required information", 400);

    const result = await addAgentToBoard(
      parseInt(String(parsed.data.projectId), 10),
      String(parsed.data.agentId),
      session.userId,
    );
    if (!result.ok) return reply(result.message, result.status);

    return NextResponse.json({ message: "Success", member: result.member, agent: result.member.agent });
  } catch (error) {
    console.error("[addAgent] Error:", error);
    return reply("Internal server error", 500);
  }
};

export const { GET, HEAD, POST, PUT, PATCH, DELETE, OPTIONS } = appTaskWriteHandlers(
  { POST: async () => addAgent },
  { authenticate: async () => null },
);

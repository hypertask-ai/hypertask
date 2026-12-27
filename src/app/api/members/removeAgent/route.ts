import { NextResponse } from "next/server";
import { z } from "zod";
import { appTaskWriteHandlers } from "@/lib/api/task-writes/appRoute";
import { getSessionUser } from "@/lib/auth/getSessionUser";
import { removeAgentFromBoard } from "@/utils/controllers/agents/boardMembers";

export const runtime = "nodejs";

const presentId = z.union([z.string(), z.number()]).refine(Boolean).transform(String);
const bodySchema = z.object({
  projectId: presentId.transform((value) => parseInt(value, 10)),
  agentId: presentId,
});

export const { GET, HEAD, POST, PUT, PATCH, DELETE, OPTIONS } = appTaskWriteHandlers({
  POST: async () => async (request, authenticated) => {
    const session = authenticated ?? (await getSessionUser(request.headers));
    if (!session) return NextResponse.json({ message: "Unauthorized" }, { status: 401 });

    try {
      const parsed = bodySchema.safeParse(await request.json());
      if (!parsed.success) {
        return NextResponse.json({ message: "Missing required information" }, { status: 400 });
      }
      const result = await removeAgentFromBoard(parsed.data.projectId, parsed.data.agentId, session.userId);
      if (!result.ok) return NextResponse.json({ message: result.message }, { status: result.status });
      return NextResponse.json({ message: "Success" });
    } catch (error) {
      console.error("[removeAgent] Error:", error);
      return NextResponse.json({ message: "Internal server error" }, { status: 500 });
    }
  },
});

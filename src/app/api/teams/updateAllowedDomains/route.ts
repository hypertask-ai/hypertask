import { NextResponse } from "next/server";
import { z } from "zod";
import { appTaskWriteHandlers } from "@/lib/api/task-writes/appRoute";
import { normalizeDomain } from "@/lib/auth/emailDomain";
import { getSessionUser } from "@/lib/auth/getSessionUser";
import prisma from "@/lib/prisma";

export const runtime = "nodejs";

const bodySchema = z.object({ teamId: z.string().min(1), domains: z.array(z.unknown()) });
const reply = (status: number, message: string) => NextResponse.json({ message }, { status });

export const { GET, HEAD, POST, PUT, PATCH, DELETE, OPTIONS } = appTaskWriteHandlers({
  POST: async () => async (request, authenticated) => {
    try {
      const session = authenticated ?? (await getSessionUser(request.headers));
      if (!session) return NextResponse.json({ error: "Unauthorized", code: "SESSION_REQUIRED" }, { status: 401 });
      const parsed = bodySchema.safeParse(await request.json());
      if (!parsed.success) return reply(400, "Missing Required Data!");
      const where = { id: parsed.data.teamId };
      const team = await prisma.team.findUnique({
        relationLoadStrategy: "join",
        where,
        include: { googleAccount: true },
      });
      if (!team) return reply(404, "Team not found");
      const isOwner = team.googleAccount.userId === session.userId;
      if (!isOwner) return reply(403, "Only the team owner can update allowed domains");
      const allowed = new Set<string>();
      for (const raw of parsed.data.domains) {
        const result = normalizeDomain(raw);
        if (!result.ok) return reply(400, result.reason);
        allowed.add(result.domain);
      }
      await prisma.team.update({
        where,
        data: { allowedEmailDomains: Array.from(allowed) },
        select: { id: true },
      });
      return reply(200, "success");
    } catch {
      console.error("[teams/updateAllowedDomains] request failed");
      return reply(400, "error");
    }
  },
}, { authorizationEndpoint: "shared-session" });

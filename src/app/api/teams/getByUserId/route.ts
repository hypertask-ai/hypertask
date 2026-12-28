import type { NextRequest } from "next/server";
import { allMethods, res } from "@/lib/api/legacyRoute";
import prisma from "@/lib/prisma";
import { VISIBLE_ROW_STATUS } from "@/lib/db/softDeleteReads";
import { getSessionUser } from "@/lib/auth/getSessionUser";

export const runtime = "nodejs";

const handler = async (req: NextRequest) => {
  const session = await getSessionUser(req.headers);
  if (!session) {
    return res.status(401).json({ message: "Unauthorized" });
  }
  try {
    const team = await prisma.team.findFirst({
      relationLoadStrategy: "join",
      where: {
        googleAccount: {
          userId: session.userId,
        },
      },
      include: {
        projects: { where: { status: VISIBLE_ROW_STATUS } },
        members: true,
        googleAccount: true,
        team_activity: true,
      },
    });

    return res.status(200).json(team);
  } catch (error) {
    console.error("[teams/getByUserId] request failed");
    return res.status(500).json({ message: "Failed to load team" });
  }
};

export const { GET, HEAD, POST, PUT, PATCH, DELETE, OPTIONS } = allMethods(handler);

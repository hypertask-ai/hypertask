import { NextApiHandler, NextApiRequest, NextApiResponse } from "next";
import prisma from "@/lib/prisma";
import { VISIBLE_ROW_STATUS } from "@/lib/db/softDeleteReads";
import { getSessionUser } from "@/lib/auth/getSessionUser";

const handler: NextApiHandler = async (
  req: NextApiRequest,
  res: NextApiResponse
) => {
  const session = await getSessionUser(
    new Headers(req.headers as Record<string, string>)
  );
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

export default handler;

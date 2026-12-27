import { logDesktopCliResponse } from "@/lib/auth/desktopCliTokenUser";
import { NextApiHandler, NextApiRequest, NextApiResponse } from "next";

import { normalizeDomain } from "@/lib/auth/emailDomain";
import { getSessionUser } from "@/lib/auth/getSessionUser";
import prisma from "@/lib/prisma";

const handler: NextApiHandler = async (
  req: NextApiRequest,
  res: NextApiResponse
) => {
  if (req.method !== "POST") {
    return res.status(405).json({ message: "Method not allowed" });
  }

  try {
    const session = await getSessionUser(new Headers(req.headers as Record<string, string>));
  logDesktopCliResponse(session, req, res);
    if (!session) {
      return res
        .status(401)
        .json({ error: "Unauthorized", code: "SESSION_REQUIRED" });
    }

    const { teamId, domains } = req.body;

    if (!teamId || !Array.isArray(domains)) {
      return res.status(400).json({ message: "Missing Required Data!" });
    }

    const team = await prisma.team.findUnique({
      relationLoadStrategy: "join",
      where: { id: teamId },
      include: { googleAccount: true },
    });

    if (!team) {
      return res.status(404).json({ message: "Team not found" });
    }

    if (team.googleAccount.userId !== session.userId) {
      return res
        .status(403)
        .json({ message: "Only the team owner can update allowed domains" });
    }

    const normalized: string[] = [];
    for (const raw of domains) {
      const result = normalizeDomain(raw);
      if (!result.ok) {
        return res.status(400).json({ message: result.reason });
      }
      normalized.push(result.domain);
    }

    await prisma.team.update({
      where: { id: teamId },
      data: { allowedEmailDomains: Array.from(new Set(normalized)) },
    });

    return res.status(200).json({ message: "success" });
  } catch (error) {
    console.error("[teams/updateAllowedDomains] request failed");
    return res.status(400).json({ message: "error" });
  }
};

export default handler;

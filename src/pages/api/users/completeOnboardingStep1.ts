import { NextApiHandler, NextApiRequest, NextApiResponse } from "next";
import { z } from "zod";

import { getSessionUser } from "@/lib/auth/getSessionUser";
import prisma from "@/lib/prisma";
import { provisionFirstWorkspace } from "@/utils/controllers/users/provisionFirstWorkspace";

const requiredText = z.string().trim().min(1);

function discardClientUserId(body: unknown): unknown {
  if (typeof body !== "object" || body === null || Array.isArray(body)) return body;
  return Object.fromEntries(Object.entries(body).filter(([key]) => key !== "userId"));
}

const onboardingStep1Schema = z.preprocess(
  discardClientUserId,
  z.strictObject({
    teamTitle: requiredText,
    companySize: requiredText,
    companyRole: requiredText,
  }),
);

const handler: NextApiHandler = async (req: NextApiRequest, res: NextApiResponse) => {
  if (req.method !== "POST") return res.status(405).json({ message: "Method not allowed" });

  try {
    const session = await getSessionUser(new Headers(req.headers as Record<string, string>));
    if (!session) return res.status(401).json({ message: "Unauthorized" });

    const parsed = onboardingStep1Schema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ message: "Bad request. missing or invalid info" });
    const { teamTitle, companySize, companyRole } = parsed.data;

    const user = await prisma.user.findUnique({
      relationLoadStrategy: "join",
      where: { id: session.userId },
      include: { UserSetting: { include: { user: true, favorites: true } } },
    });
    if (!user) return res.status(404).json({ message: "User doesn't exist" });

    const ownedTeam = await prisma.team.findFirst({
      where: { googleAccount: { userId: user.id } },
      orderBy: { createdAt: "asc" },
    });
    if (ownedTeam) return res.status(200).json({ response: { Project: null, Team: ownedTeam } });

    const response = await provisionFirstWorkspace(
      user,
      undefined,
      teamTitle,
      "MyBoard",
      companySize,
      companyRole,
      { createInitialBoard: false },
    );
    if (!response) return res.status(500).json({ message: "Onboarding step failed" });
    return res.status(200).json({ response });
  } catch (error) {
    console.error("completeOnboardingStep1 error:", error);
    return res.status(500).json({ message: "Onboarding step failed" });
  }
};

export default handler;

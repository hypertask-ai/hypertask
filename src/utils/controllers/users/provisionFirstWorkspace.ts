import { Status } from "@prisma/client";
import prisma from "@/lib/prisma";
import { adoptGuestBoards } from "@/utils/controllers/demo/adoptGuestBoards";
import { CompleteOnboardingFirstStepProvisioning, type OnboardingUser } from "@/utils/controllers/users/completeOnboardingStep";

export async function provisionFirstWorkspace(
  user: OnboardingUser,
  previousSessionToken: string | undefined | null,
  teamTitle: string,
  boardTitle: string,
  companySize: string,
  companyRole: string,
  options: Parameters<typeof CompleteOnboardingFirstStepProvisioning>[5] & {
    keepDemoBoard?: boolean;
    onlyIfEmpty?: boolean;
  } = {},
) {
  const { keepDemoBoard: keepDemoBoardOverride, onlyIfEmpty, ...onboardingOptions } = options;
  const keepDemoBoard = keepDemoBoardOverride ?? true;

  if (keepDemoBoard && await adoptGuestBoards(previousSessionToken, user.id) > 0) {
    const Project = await prisma.project.findFirst({
      relationLoadStrategy: "join",
      where: { ownerId: user.id, status: Status.Normal },
      include: { team: true },
    });
    if (!Project?.team) throw new Error("Adopted workspace not found");
    return { Project, Team: Project.team };
  }

  if (onlyIfEmpty) {
    const [ownedBoard, membership] = await Promise.all([
      prisma.project.findFirst({ where: { ownerId: user.id }, select: { id: true } }),
      prisma.member.findFirst({ where: { userId: user.id }, select: { id: true } }),
    ]);
    if (ownedBoard || membership) return null;
  }

  return CompleteOnboardingFirstStepProvisioning(user, teamTitle, boardTitle, companySize, companyRole, onboardingOptions);
}

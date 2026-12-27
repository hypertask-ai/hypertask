import type { ProjectId, UserId } from "@/lib/ids";
import prisma from "@/lib/prisma";
import { fetchInstallationToken } from "@/lib/github/appApi";
import type { ParsedGithubPullRequestUrl } from "./githubPullRequests";

type BoardPullRequestAccessDependencies = {
  db?: Pick<typeof prisma, "boardGithubRepository">;
  enabled?: (userId: UserId | number) => Promise<boolean>;
  installationToken?: (installationId: string, repositoryId: string) => Promise<string>;
};

export async function boardPullRequestAuthorization(
  projectId: ProjectId | number,
  parsed: ParsedGithubPullRequestUrl,
  userId: UserId | number,
  {
    db = prisma,
    enabled = (id: number) =>
      Promise.resolve(true),
    installationToken = (installationId: string, repositoryId: string) =>
      fetchInstallationToken(installationId, fetch, { repositoryId }),
  }: BoardPullRequestAccessDependencies = {},
): Promise<string | null> {
  try {
    if (!(await enabled(userId))) return null;

    const mapping = await db.boardGithubRepository.findFirst({
      where: {
        projectId,
        fullName: `${parsed.owner}/${parsed.repository}`,
        provenance: "installed",
        revokedAt: null,
        installationId: { not: null },
        repositoryId: { not: null },
      },
      select: { installationId: true, repositoryId: true },
    });
    if (!mapping?.installationId || !mapping.repositoryId) return null;

    return `Bearer ${await installationToken(mapping.installationId, mapping.repositoryId)}`;
  } catch {
    return null;
  }
}

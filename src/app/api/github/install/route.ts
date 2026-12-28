import { NextRequest } from "next/server";
import { z } from "zod";

import {
  getGithubConnectPrincipal,
  isTrustedMutationOrigin,
  noStore,
  redirectWithAttempt,
  refusePrincipal,
} from "@/app/api/github/_lib";
import { checkRestRateLimit } from "@/lib/api/rateLimit";
import { getGithubAppConfig } from "@/lib/github/appConfig";
import { findBoardGithubAdmin } from "@/lib/github/installAuthority";
import type { ProjectId, TeamId, UserId } from "@/lib/ids";
import { createGithubInstallAttempt } from "@/lib/github/oauthState";
import type { ProjectId, UserId } from "@/lib/ids";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const installBodySchema = z.object({
  projectId: z.union([
    z.number(),
    z.string().regex(/^[1-9][0-9]{0,9}$/).transform(Number),
  ]).pipe(z.number().int().positive().max(2147483647)),
});

async function readProjectId(request: NextRequest): Promise<number | null> {
  let body: unknown;
  try {
    const contentType = request.headers.get("content-type") ?? "";
    if (contentType.startsWith("application/json")) {
      body = await request.json().catch((error: unknown) => {
        console.warn("[github/install] request body is not valid JSON", error instanceof Error ? error.name : "unknown");
        return null;
      });
    } else if (contentType.startsWith("application/x-www-form-urlencoded")) {
      body = { projectId: (await request.formData()).get("projectId") };
    }
  } catch {
    return null;
  }
  const parsed = installBodySchema.safeParse(body);
  return parsed.success ? parsed.data.projectId : null;
}

export async function POST(request: NextRequest) {
  const principal = await getGithubConnectPrincipal(request);
  if (principal.status !== "allowed") return refusePrincipal(principal);
  if (principal.source !== "cli-bearer" && !isTrustedMutationOrigin(request)) return noStore({ error: "Forbidden" }, 403);

  const projectId = await readProjectId(request);
  if (projectId === null) return noStore({ error: "A board projectId is required" }, 400);

  const config = getGithubAppConfig();
  if (!config) return noStore({ error: "GitHub is not configured" }, 503);

  const admin = await findBoardGithubAdmin(principal.userId as UserId, projectId as ProjectId);
  if (!admin) {
    return noStore(
      { error: "Only the board owner, a board admin in this team or the team owner can connect GitHub" },
      403,
    );
  }

  const limited = await checkRestRateLimit(principal.userId, "write");
  if (limited) return limited;

  const attempt = createGithubInstallAttempt(
    {
      installationId: null,
      phase: "install",
      projectId: admin.projectId as ProjectId,
      teamId: admin.teamId as TeamId,
      userId: principal.userId as UserId,
    },
    config.stateSecret,
  );
  const installUrl = new URL(
    `https://github.com/apps/${encodeURIComponent(config.slug)}/installations/new`,
  );
  installUrl.searchParams.set("state", attempt.state);
  return redirectWithAttempt(request, installUrl, attempt.nonce, 303);
}

import { getSessionUser } from "@/lib/auth/getSessionUser";
import { HTPR_7865_AGENT_CREATOR_FILTER_FLAG } from "@/lib/flags/definitions/htpr-7865-agent-creator-filter";
import { HTPR_9889_BOARD_CARD_STABILITY_FLAG } from "@/lib/flags/definitions/htpr-9889-board-card-stability";
import "server-only";
import { cache } from "react";
import { randomUUID } from "node:crypto";
import { cookies, headers } from "next/headers";
import { getServerCookieUser } from "@/lib/auth/serverUser";
import { HTPR_7406_DESKTOP_SERVER_BOARD_FLAG , HTPR_7725_SAVED_VIEW_ASSIGNEE_FLAG , HTPR_7776_DEFAULT_VIEW_FILTERS_FLAG,
  HTPR_9938_COLD_SSR_PARALLEL_DB_FLAG } from "@/lib/flags/keys";
import { featureFlagsForUser } from "@/lib/flags";
import getBoardTasks from "@/utils/controllers/projects/getBoardTasks";
import { recordHumanBoardActivity } from "@/lib/ai/humanBoardActivity";
import notificationGetCount from "@/utils/controllers/notifications/getCountWithBoardAccessRequests";
import { fetchUserPreferenceController } from "@/utils/controllers/users/fetch_preferences";
import { DEFAULT_CARD_PARTS, resolveCardParts, shownCardParts } from "@/lib/kanban/cardParts";
import { BOARD_DISPLAY_COOKIE, defaultBoardDisplay, parseBoardDisplay, requestShowsMobile } from "./boardDisplay";
import { BOARD_DOCUMENT_ROUTE_HEADER, BOARD_DOCUMENT_TIMEOUT_MS,
  projectBoardDocumentPayload, projectBoardDocumentUser, type BoardDocument } from "./boardDocument";
import { hydrateBoardSections, hydrateBoardWithPayload, type BoardTasksPayload } from "./boardPayload";
import { pinProjectViewToUrl, projectBoardFirstScreen } from "./boardView";

const SAVED_CARD_PARTS_TIMEOUT_MS = 300;

async function savedCardParts(userId: number) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const read = fetchUserPreferenceController(userId).then(({ status, res }) => status === 500
    ? undefined
    : shownCardParts(resolveCardParts("cardParts" in res ? res.cardParts : undefined, undefined) ?? DEFAULT_CARD_PARTS));
  try {
    return await Promise.race([read, new Promise<undefined>((resolve) => { timer = setTimeout(() => resolve(undefined), SAVED_CARD_PARTS_TIMEOUT_MS); })]);
  } finally {
    clearTimeout(timer);
  }
}

export async function readBoardDocument(route: string, displayCookie: string | undefined, deadline = Infinity): Promise<BoardDocument | null> {
  const url = new URL(route, "https://app.hypertask.ai");
  if (url.pathname !== "/project") return null;
  const user = await getServerCookieUser();
  if (!user || performance.now() > deadline) return null;
  const principal = await getSessionUser(await headers());
  if (!principal || principal.userId !== user.id) return null;
  const flags = await featureFlagsForUser(user.id);
  if (performance.now() > deadline) return null;
  const cookieDisplay = parseBoardDisplay(displayCookie, user.id, { desktopChat: true });
  if (!cookieDisplay && displayCookie !== undefined) return null;
  const display = cookieDisplay ??
    (flags[HTPR_9938_COLD_SSR_PARALLEL_DB_FLAG] === true ? defaultBoardDisplay(user.id, { isMobile: requestShowsMobile(await headers()) }) : null);
  if (!display) return null;
  if (!display.isMobile && (display.board.chatPinned || (display.board.openChat && !display.board.chatSuppressed)) &&
      flags[HTPR_7406_DESKTOP_SERVER_BOARD_FLAG] !== true) return null;
  const projectId = Number(url.searchParams.get("id"));
  if (!Number.isSafeInteger(projectId) || projectId <= 0 || performance.now() > deadline) return null;
  const [response, counts, cardParts] = await Promise.all([
    getBoardTasks(projectId, user.id, user.id, { parallel: flags[HTPR_9938_COLD_SSR_PARALLEL_DB_FLAG] === true }),
    notificationGetCount(user.id, principal),
    display.cardParts || flags[HTPR_9889_BOARD_CARD_STABILITY_FLAG] !== true ? undefined : savedCardParts(user.id),
  ]);
  if (performance.now() > deadline || response.status !== 200 || !("tasks" in response.json) ||
      counts.status !== 200 || !("all" in counts.json) || !("unseen" in counts.json)) return null;
  const payload = projectBoardDocumentPayload(response.json as unknown as BoardTasksPayload);
  if (payload.project?.id !== projectId) return null;
  void recordHumanBoardActivity(projectId, principal);
  const viewSlug = url.searchParams.get("view");
  const runtimeContext = {
    agentCreatorFilterEnabled: flags[HTPR_7865_AGENT_CREATOR_FILTER_FLAG] === true,
    legacyAgentAssigneeMatch: flags[HTPR_7725_SAVED_VIEW_ASSIGNEE_FLAG] === false,
    legacyMissingPersonalViewFilters: flags[HTPR_7776_DEFAULT_VIEW_FILTERS_FLAG] === false,
  };
  const hydratedProject = hydrateBoardWithPayload(payload.project, payload, runtimeContext);
  const pinnedProject = pinProjectViewToUrl(hydratedProject, viewSlug);
  const project = pinnedProject === hydratedProject
    ? hydratedProject
    : hydrateBoardSections(pinnedProject, runtimeContext);
  const selection = projectBoardFirstScreen(project, url.searchParams.get("surface"), display.boardLayout, viewSlug);
  const now = new Date().toISOString();
  const generation = randomUUID();
  const data = {
    user: projectBoardDocumentUser(user), projectId, payload,
    projects: { accountId: user.id, dataOrigin: "network", projectsCompleteness: "active-board-only",
      networkRequestScopeKey: `${user.id}:${projectId}`, networkRequestGeneration: 0, networkRequestId: generation, serverDocumentGeneration: generation,
      activeBoardPayloadLoaded: true, updatedProjects: [project], notificationsCount: counts.json },
  } as unknown as BoardDocument["data"];
  return {
    schemaVersion: 1, buildVersion: process.env.VERCEL_GIT_COMMIT_SHA ?? "board-document-v1",
    scope: { accountId: user.id, route: "/project", generation },
    authorization: { outcome: "authorized", checkedAt: now }, fetchedAt: now, now, display: cardParts ? { ...display, cardParts } : display,
    displayDefaulted: cookieDisplay === null,
    flags: { accountId: user.id, evaluatedAt: now, values: flags }, completeness: "complete", projectsCompleteness: "active-board-only",
    selection: { view: selection.slug ?? null, surface: selection.surface, split: null, focus: null },
    data,
  };
}

export const getServerBoardDocument = cache(async (): Promise<BoardDocument | null> => {
  const requestHeaders = await headers();
  const route = requestHeaders.get(BOARD_DOCUMENT_ROUTE_HEADER);
  if (!route || requestHeaders.get("rsc") === "1") return null;
  const cookieStore = await cookies();
  const displayCookie = cookieStore.get(BOARD_DISPLAY_COOKIE)?.value;
  const deadline = performance.now() + BOARD_DOCUMENT_TIMEOUT_MS;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const snapshot = await Promise.race([
      readBoardDocument(route, displayCookie, deadline).catch(() => null),
      new Promise<null>(resolve => { timer = setTimeout(() => resolve(null), BOARD_DOCUMENT_TIMEOUT_MS); }),
    ]);
    return performance.now() <= deadline ? snapshot : null;
  } finally {
    clearTimeout(timer);
  }
});

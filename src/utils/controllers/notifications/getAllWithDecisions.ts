import type { SessionUser } from "@/lib/auth/getSessionUser";
import { getOwnerBoardAccessNotifications } from "@/lib/agents/boardAccessRequests/service";
import notificationGetAll from "@/utils/controllers/notifications/getAll";
import { visibleUserInboxWhere } from "@/utils/controllers/notifications/visibleInboxScope";
import { getDecisionComments } from "@/utils/controllers/notifications/decisionTasks";
import { getInboxTabs } from "@/utils/helperFunctions/helperFunctions";
import type { INotification } from "@/models/model";
import { isFeatureEnabled } from "@/lib/flags";
import { HTPR_7311_DECISION_COMMENT_LINK_FLAG, HTPR_9938_COLD_SSR_PARALLEL_DB_FLAG } from "@/lib/flags/keys";

type InboxResponse = Awaited<ReturnType<typeof notificationGetAll>>;
type InboxJson = {
  notifications?: INotification[];
  splitsNoImportant?: Parameters<typeof getInboxTabs>[1];
  showImportantSplit?: boolean;
};

function mergeDecisions(
  response: InboxResponse,
  json: InboxJson,
  decisionComments: Awaited<ReturnType<typeof getDecisionComments>>,
  decisionCommentLinkEnabled: boolean,
  requests: Awaited<ReturnType<typeof getOwnerBoardAccessNotifications>>,
): InboxResponse {
  const notifications = (json.notifications ?? []).map((notification) => {
    const decisionCommentId = notification.taskId != null
      ? decisionComments.get(notification.taskId)?.commentId
      : undefined;
    return decisionCommentId
      ? { ...notification, isDecision: true, ...(decisionCommentLinkEnabled ? { decisionCommentId } : {}) }
      : notification;
  });
  if (requests.length === 0 && decisionComments.size === 0) return response;
  const rows = requests.length === 0 ? notifications : [...notifications, ...requests as unknown as INotification[]]
    .filter((row, index, all) => all.findIndex(other => String(other.id) === String(row.id)) === index)
    .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime() || Number(b.id) - Number(a.id));
  return {
    status: response.status,
    json: {
      ...json,
      notifications: rows,
      structuredData: getInboxTabs(rows, json.splitsNoImportant, json.showImportantSplit),
    },
  } as unknown as InboxResponse;
}

export default async function notificationGetAllWithDecisions(
  userId: string | string[],
  principal?: SessionUser,
): Promise<InboxResponse> {
  const parsedUserId = parseInt(userId as string);
  const parallelReads = await isFeatureEnabled(HTPR_9938_COLD_SSR_PARALLEL_DB_FLAG, parsedUserId);
  const readDecisionComments = () => getDecisionComments(parsedUserId, visibleUserInboxWhere(parsedUserId));
  const readDecisionCommentLinkFlag = () => isFeatureEnabled(HTPR_7311_DECISION_COMMENT_LINK_FLAG, parsedUserId).catch(() => false);
  const readRequests = () => getOwnerBoardAccessNotifications(principal?.userId === parsedUserId ? principal : undefined);

  let response: InboxResponse;
  let json: InboxJson;
  let decisionComments: Awaited<ReturnType<typeof getDecisionComments>>;
  let decisionCommentLinkEnabled: boolean;
  let requests: Awaited<ReturnType<typeof getOwnerBoardAccessNotifications>>;
  if (parallelReads) {
    [response, decisionComments, decisionCommentLinkEnabled, requests] = await Promise.all([
      notificationGetAll(userId), readDecisionComments(), readDecisionCommentLinkFlag(), readRequests(),
    ]);
    json = response.json as InboxJson;
    if (response.status !== 200 || !Array.isArray(json?.notifications)) return response;
  } else {
    response = await notificationGetAll(userId);
    json = response.json as InboxJson;
    if (response.status !== 200 || !Array.isArray(json?.notifications)) return response;
    decisionComments = await readDecisionComments();
    decisionCommentLinkEnabled = await readDecisionCommentLinkFlag();
    requests = await readRequests();
  }
  return mergeDecisions(response, json, decisionComments, decisionCommentLinkEnabled, requests);
}

import type { SessionUser } from "@/lib/auth/getSessionUser";
import { getOwnerBoardAccessNotifications } from "@/lib/agents/boardAccessRequests/service";
import notificationGetCount from "./getCount";

export default async function getCountWithBoardAccessRequests(userId: number, principal?: SessionUser) {
  const [response, requests] = await Promise.all([
    notificationGetCount(userId),
    getOwnerBoardAccessNotifications(principal?.userId === userId ? principal : undefined),
  ]);
  if (response.status !== 200 || typeof response.json.all !== "number") return response;
  return { ...response, json: { all: response.json.all + requests.length, unseen: response.json.unseen || (requests.some(row => !row.seen) ? 1 : 0) } };
}

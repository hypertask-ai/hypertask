import { methodNotAllowed } from "@/lib/api/methodNotAllowed";
import { sharedSessionRead } from "@/lib/api/sharedSessionRead";
import getAllTeamsMinimal from "@/utils/controllers/teams/getAllMinimal";

export const runtime = "nodejs";

export const POST = sharedSessionRead(async (userId) => {
  const { status, json } = await getAllTeamsMinimal(userId);
  return { status, body: json };
});

export {
  methodNotAllowed as GET, methodNotAllowed as HEAD, methodNotAllowed as PUT,
  methodNotAllowed as PATCH, methodNotAllowed as DELETE, methodNotAllowed as OPTIONS,
};

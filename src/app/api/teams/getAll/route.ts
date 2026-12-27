import { methodNotAllowed } from "@/lib/api/methodNotAllowed";
import { sharedSessionRead } from "@/lib/api/sharedSessionRead";
import getAllTeams from "@/utils/controllers/teams/getAll";

export const runtime = "nodejs";

export const POST = sharedSessionRead(async (userId) => {
  const { status, json } = await getAllTeams(userId);
  return { status, body: json };
});

export {
  methodNotAllowed as GET, methodNotAllowed as HEAD, methodNotAllowed as PUT,
  methodNotAllowed as PATCH, methodNotAllowed as DELETE, methodNotAllowed as OPTIONS,
};

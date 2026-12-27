import { methodNotAllowed } from "@/lib/api/methodNotAllowed";
import { sharedSessionRead } from "@/lib/api/sharedSessionRead";
import getUserById from "@/utils/controllers/users/getById";

export const runtime = "nodejs";

export const GET = sharedSessionRead(async (userId) => {
  const { status, res } = await getUserById(userId);
  return { status, body: res };
});

export {
  methodNotAllowed as HEAD, methodNotAllowed as POST, methodNotAllowed as PUT,
  methodNotAllowed as PATCH, methodNotAllowed as DELETE, methodNotAllowed as OPTIONS,
};

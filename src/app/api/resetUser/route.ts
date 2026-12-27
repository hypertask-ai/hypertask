import { NextResponse } from "next/server";
import { z } from "zod";
import { appTaskWriteHandlers } from "@/lib/api/task-writes/appRoute";
import { resetUserAccount } from "@/utils/controllers/users/resetUserAccount";

export const runtime = "nodejs";

const bodySchema = z.object({
  userToResetId: z.number().refine(Boolean),
  newOwnerId: z.union([z.number(), z.string()]).refine(Boolean),
});

export const { GET, HEAD, POST, PUT, PATCH, DELETE, OPTIONS } = appTaskWriteHandlers({
  POST: async () => async (request) => {
    const adminPassword = process.env.ADMIN_USER_RESET_PW;
    if (!adminPassword || request.headers.get("x-admin-password") !== adminPassword) {
      return NextResponse.json({ message: "Unauthorized" }, { status: 401 });
    }

    const parsed = bodySchema.safeParse(await request.json());
    if (!parsed.success) {
      return NextResponse.json({ message: "Missing required parameters" }, { status: 400 });
    }

    const response = await resetUserAccount(parsed.data.userToResetId, parsed.data.newOwnerId);
    return NextResponse.json(response.json, { status: response.status });
  },
}, { authenticate: async () => null });

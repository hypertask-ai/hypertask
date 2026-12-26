import { readJsonBody } from "@/lib/mcp/readJsonBody";
import { loadCurrentUser } from "@/lib/auth/currentUser";
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { cookies } from "next/headers";
import { isValidUser } from "@/utils/edgeHelpers";
import prisma from "@/lib/prisma";
import { getProjectWhere } from "@/utils/controllers/projects/getAllIncludes";
import {
  CustomFieldValidationError,
  reorderCustomFields,
} from "@/utils/controllers/customFields";
import { customFieldIdListSchema, positiveIntegerIdSchema } from "../_lib/schemas";

const reorderBodySchema = z.object({
  projectId: positiveIntegerIdSchema,
  orderedFieldIds: customFieldIdListSchema,
});

const requiredFieldsResponse = () =>
  NextResponse.json(
    { error: "projectId and orderedFieldIds are required" },
    { status: 400 }
  );

export async function POST(request: NextRequest) {
  try {
    const currentUser = await loadCurrentUser(request.headers, true).catch((error: unknown) => {
      console.warn("[customFields/reorder] Could not load current user", error instanceof Error ? error.name : "unknown");
      return null;
    });
    const { isValid, user } = currentUser
      ? { isValid: true, user: currentUser.user }
      : isValidUser((await cookies()).get("nookies_user")?.value);

    if (!isValid || !user) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    const bodyResult = await readJsonBody<unknown>(request, {
      invalidJson: () => NextResponse.json({ error: "Invalid JSON" }, { status: 400 }),
      invalidObject: requiredFieldsResponse,
    });
    if (!bodyResult.ok) return bodyResult.response;
    const parsed = reorderBodySchema.safeParse(bodyResult.body);
    if (!parsed.success) return requiredFieldsResponse();
    const { projectId, orderedFieldIds } = parsed.data;

    const project = await prisma.project.findFirst({
      where: { id: projectId, ...getProjectWhere(user.id) },
      select: { id: true },
    });
    if (!project) {
      return NextResponse.json({ error: "Forbidden" }, { status: 403 });
    }

    const fields = await reorderCustomFields(projectId, orderedFieldIds);
    return NextResponse.json(fields);
  } catch (error) {
    if (error instanceof CustomFieldValidationError) {
      return NextResponse.json({ error: error.message }, { status: 400 });
    }
    console.error("POST /api/customFields/reorder error:", error);
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}

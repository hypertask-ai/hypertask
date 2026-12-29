import { withAgentScopeRequest } from "@/lib/auth/agentScope";
import { getSessionUser } from "@/lib/auth/getSessionUser";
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
  getCustomFieldForProjectById,
  upsertCustomFieldValue,
} from "@/utils/controllers/customFields";
import {
  customFieldIdSchema,
  customFieldValueSchema,
  positiveIntegerIdSchema,
} from "../_lib/schemas";

const setValueBodySchema = z.object({
  fieldId: customFieldIdSchema,
  taskId: positiveIntegerIdSchema,
  value: customFieldValueSchema.optional(),
});

const requiredFieldsResponse = () =>
  NextResponse.json({ error: "fieldId and taskId are required" }, { status: 400 });

function settledValue<T>(result: PromiseSettledResult<T>): T {
  if (result.status === "rejected") throw result.reason;
  return result.value;
}

export async function POST(request: NextRequest) {
  return withAgentScopeRequest(request, () => setCustomFieldValue(request));
}

async function setCustomFieldValue(request: NextRequest) {
  try {
    const currentUser = await loadCurrentUser(request.headers, true).catch((error: unknown) => {
      console.warn("[customFields/value] Could not load current user", error instanceof Error ? error.name : "unknown");
      return null;
    });
    const { isValid, user } = currentUser
      ? { isValid: true, user: currentUser.user }
      : isValidUser((await cookies()).get("nookies_user")?.value);

    if (!isValid || !user) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    const [sessionSettled, bodySettled] = await Promise.allSettled([
      getSessionUser(request.headers).catch((error: unknown) => {
        console.warn("[customFields/value] Could not load session user", error instanceof Error ? error.name : "unknown");
        return null;
      }),
      readJsonBody<unknown>(request, {
        invalidJson: () => NextResponse.json({ error: "Invalid JSON" }, { status: 400 }),
        invalidObject: requiredFieldsResponse,
      }),
    ]);
    const actingAgentId = settledValue(sessionSettled)?.agentId;
    const bodyResult = settledValue(bodySettled);
    if (!bodyResult.ok) return bodyResult.response;
    const parsed = setValueBodySchema.safeParse(bodyResult.body);
    if (!parsed.success) return requiredFieldsResponse();
    const { fieldId, taskId, value } = parsed.data;

    const task = await prisma.task.findUnique({
      where: {
        id: taskId,
        ...(actingAgentId ? { project: getProjectWhere(user.id, actingAgentId) } : {}),
      },
      select: { projectId: true },
    });
    if (!task) {
      return NextResponse.json({ error: "Task not found" }, { status: 404 });
    }

    const project = await prisma.project.findFirst({
      where: {
        id: task.projectId,
        ...getProjectWhere(user.id),
        ...(actingAgentId ? { AND: [getProjectWhere(user.id, actingAgentId)] } : {}),
      },
      select: { id: true },
    });
    if (!project) {
      return NextResponse.json({ error: "Forbidden" }, { status: 403 });
    }

    const customField = await getCustomFieldForProjectById(task.projectId, fieldId);
    if (!customField) {
      return NextResponse.json(
        { error: "Custom field not found on the task's project" },
        { status: 404 }
      );
    }

    const result = await upsertCustomFieldValue(
      customField.id,
      taskId,
      value ?? null
    );

    return NextResponse.json(result ?? { deleted: true });
  } catch (error) {
    if (error instanceof CustomFieldValidationError) {
      return NextResponse.json({ error: error.message }, { status: 400 });
    }
    console.error("POST /api/customFields/value error:", error);
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}

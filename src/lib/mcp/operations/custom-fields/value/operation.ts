import type { AgentId, ProjectId, UserId } from "@/lib/ids";
import { requireAgentWriteRole } from "@/lib/mcp/agents/readRoleGuard";
import { reportMcpOperationCrash } from "@/lib/mcp/operationCrashReport";
import { wrapMcpRoute, checkMcpRouteRateLimit as checkMcpRateLimit, validateMcpRouteAuth as validateMcpAuth } from '@/lib/mcp/routeWrapper'
import { CustomFieldType } from "@prisma/client";
import { NextRequest, NextResponse } from "next/server";


import { refuseUnknownFields } from "@/lib/mcp/registry/task-write-body";
import prisma from "@/lib/prisma";
import { getProjectWhere } from "@/utils/controllers/projects/getAllIncludes";
import { validateProjectAccess } from "@/lib/mcp/tasks/services";
import {
  CustomFieldValidationError,
  createCustomField,
  getCustomFieldForProjectById,
  getCustomFieldForProjectByName,
  upsertCustomFieldValue,
} from "@/utils/controllers/customFields";
import {
  customFieldValueSetOperation,
  describeCustomFieldIssue,
} from "@/lib/mcp/registry/custom-fields";

function validationError(error: string, field: string, code: string) {
  return NextResponse.json(
    { success: false, error, details: { field, code } },
    { status: 400 }
  );
}

export async function POST(request: NextRequest) {
  return wrapMcpRoute(async (request: NextRequest) => {
  try {
    const rateLimited = await checkMcpRateLimit(request);
    if (rateLimited) return rateLimited;

    const ctx = await validateMcpAuth(request);
    if (!ctx) {
      return NextResponse.json(
        {
          success: false,
          error: "Unauthorized. Invalid or missing authentication token.",
        },
        { status: 401 }
      );
    }
    const roleRefusal = await requireAgentWriteRole(ctx);
    if (roleRefusal) return roleRefusal;

    let body: unknown;
    try {
      body = await request.json();
    } catch {
      return validationError(
        "Request body must be valid JSON",
        "body",
        "invalid_format"
      );
    }

    if (!body || typeof body !== "object" || Array.isArray(body)) {
      return validationError(
        "Request body must be a JSON object",
        "body",
        "invalid_type"
      );
    }

    const unknownField = refuseUnknownFields(body, Object.keys(customFieldValueSetOperation.requestFields.shape));
    if (unknownField) return unknownField;

    const parsed = customFieldValueSetOperation.restRequest.safeParse(body);
    if (!parsed.success) {
      const { message, field, code } = describeCustomFieldIssue(parsed.error, body);
      return validationError(message, field, code);
    }
    const { task_id, field_id, field_name, value } = parsed.data;

    const task = await prisma.task.findUnique({
      where: { id: task_id, project: getProjectWhere(ctx.user.id, ctx.agentId, ctx.teamScope) },
      select: { id: true, projectId: true, status: true },
    });
    if (!task || task.status === "Deleted") {
      return NextResponse.json(
        { success: false, error: "Task not found" },
        { status: 404 }
      );
    }

    const [accessRead, fieldRead] = await Promise.allSettled([
      (async () => validateProjectAccess(
        task.projectId as ProjectId,
        ctx.user.id as UserId,
        ctx.agentId as AgentId | null, ctx.teamScope
      ))(),
      (async () => field_id !== undefined
        ? getCustomFieldForProjectById(task.projectId, field_id)
        : getCustomFieldForProjectByName(task.projectId, field_name as string))(),
    ]);

    const access = settledValue(accessRead);
    if (access.error) {
      return NextResponse.json(
        { success: false, error: "Task not found or access denied" },
        { status: access.error.status === 404 ? 404 : 403 }
      );
    }

    const normalizedValue = value === null ? null : String(value);
    let customField;
    if (field_id !== undefined) {
      customField = settledValue(fieldRead);
      if (!customField) {
        return NextResponse.json(
          {
            success: false,
            error: "Custom field not found on the task's project",
          },
          { status: 404 }
        );
      }
    } else {
      const trimmedFieldName = field_name as string;
      customField = settledValue(fieldRead);
      if (!customField && normalizedValue !== null && normalizedValue !== "") {
        customField = await createCustomField(
          task.projectId,
          trimmedFieldName,
          CustomFieldType.Number
        );
      }
    }

    if (!customField) {
      return NextResponse.json({
        success: true,
        taskId: task.id,
        customField: null,
        customFieldValue: null,
        deleted: true,
      });
    }

    const customFieldValue = await upsertCustomFieldValue(
      customField.id,
      task.id,
      normalizedValue
    );

    return NextResponse.json({
      success: true,
      taskId: task.id,
      customField: {
        id: customField.id,
        name: customField.name,
        type: customField.type,
      },
      customFieldValue,
      ...(customFieldValue === null ? { deleted: true } : {}),
    });
  } catch (error) {
    if (error instanceof CustomFieldValidationError) {
      return validationError(error.message, error.field, "invalid_value");
    }
    reportMcpOperationCrash(request, error);
    return NextResponse.json(
      { success: false, error: "Internal server error" },
      { status: 500 }
    );
  }

  })(request)
}

function settledValue<T>(result: PromiseSettledResult<T>): T {
  if (result.status === "rejected") throw result.reason;
  return result.value;
}

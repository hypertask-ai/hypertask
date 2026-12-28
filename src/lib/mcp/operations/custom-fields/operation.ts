import type { AgentId, ProjectId, UserId } from "@/lib/ids";
import { requireAgentWriteRole } from "@/lib/mcp/agents/readRoleGuard";
import { reportMcpOperationCrash } from "@/lib/mcp/operationCrashReport";
import { wrapMcpRoute, checkMcpRouteRateLimit as checkMcpRateLimit, validateMcpRouteAuth as validateMcpAuth } from '@/lib/mcp/routeWrapper'
import { withIdempotentResponse } from '@/lib/mcp/idempotency/idempotentResponse'
import { NextRequest, NextResponse } from "next/server";


import { validateProjectAccess } from "@/lib/mcp/tasks/services";
import {
  CustomFieldValidationError,
  createCustomField,
  getCustomFieldsForProject,
} from "@/utils/controllers/customFields";
import {
  customFieldsCreateOperation,
  customFieldsListOperation,
  describeCustomFieldIssue,
} from "@/lib/mcp/registry/custom-fields";
import { readQueryParams } from "@/lib/mcp/registry/list-fields";

function unauthorizedResponse() {
  return NextResponse.json(
    {
      success: false,
      error: "Unauthorized. Invalid or missing authentication token.",
    },
    { status: 401 }
  );
}

function validationError(error: string, field: string, code: string) {
  return NextResponse.json(
    { success: false, error, details: { field, code } },
    { status: 400 }
  );
}

async function authenticate(request: NextRequest) {
  const rateLimited = await checkMcpRateLimit(request);
  if (rateLimited) return { response: rateLimited, ctx: null };

  const ctx = await validateMcpAuth(request);
  if (!ctx) return { response: unauthorizedResponse(), ctx: null };

  return { response: null, ctx };
}

function settledValue<T>(result: PromiseSettledResult<T>): T {
  if (result.status === "rejected") throw result.reason;
  return result.value;
}

export async function GET(request: NextRequest) {
  return wrapMcpRoute(async (request: NextRequest) => {
  try {
    const auth = await authenticate(request);
    if (!auth.ctx) return auth.response!;

    const { searchParams } = request.nextUrl;
    const query = customFieldsListOperation.restRequest.safeParse(
      readQueryParams(customFieldsListOperation.restRequest, searchParams)
    );
    if (!query.success) {
      return validationError(
        query.error.issues[0].message,
        "project_id",
        searchParams.has("project_id") ? "invalid_format" : "missing_field"
      );
    }
    const projectId = query.data.project_id;

    const [accessResult, customFieldsResult] = await Promise.allSettled([
      validateProjectAccess(
        projectId as ProjectId,
        auth.ctx.user.id as UserId,
        auth.ctx.agentId as AgentId | null, auth.ctx.teamScope
      ),
      getCustomFieldsForProject(projectId),
    ]);
    const access = settledValue(accessResult);
    if (access.error) {
      return NextResponse.json(
        { success: false, error: access.error.message },
        { status: access.error.status }
      );
    }
    const customFields = settledValue(customFieldsResult);
    return NextResponse.json({ success: true, projectId, customFields });
  } catch (error) {
    reportMcpOperationCrash(request, error);
    return NextResponse.json(
      { success: false, error: "Internal server error" },
      { status: 500 }
    );
  }

  })(request)
}

export async function POST(request: NextRequest) {
  return wrapMcpRoute(async (request: NextRequest) => {
  try {
    const auth = await authenticate(request);
    if (!auth.ctx) return auth.response!;
    const roleRefusal = await requireAgentWriteRole(auth.ctx);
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

    const parsed = customFieldsCreateOperation.restRequest.safeParse(body);
    if (!parsed.success) {
      const { message, field, code } = describeCustomFieldIssue(parsed.error, body);
      return validationError(message, field, code);
    }
    const { project_id, name, type, options } = parsed.data;

    const access = await validateProjectAccess(
      project_id as ProjectId,
      auth.ctx.user.id as UserId,
      auth.ctx.agentId as AgentId | null, auth.ctx.teamScope
    );
    if (access.error) {
      return NextResponse.json(
        { success: false, error: access.error.message },
        { status: access.error.status }
      );
    }

    return await withIdempotentResponse(
      { request, operation: 'create_custom_field', ctx: auth.ctx, projectId: project_id, requestBody: body },
      async () => {
    const customField = await createCustomField(
      project_id,
      name,
      type,
      options
    );

    return NextResponse.json({
      success: true,
      customField,
      message: `Custom field "${customField.name}" is ready`,
    });
      },
    )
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

import type { AgentId, ProjectId, UserId } from '@/lib/ids';
import { requireAgentWriteRole } from '@/lib/mcp/agents/readRoleGuard'
import { wrapMcpRoute, checkMcpRouteRateLimit as checkMcpRateLimit, validateMcpRouteAuth as validateMcpAuth } from '@/lib/mcp/routeWrapper'
import { NextRequest, NextResponse } from "next/server";


import { validateProjectAccess } from "@/lib/mcp/tasks/services";
import { deleteCustomField, getCustomFieldById } from "@/utils/controllers/customFields";

export async function DELETE(
  request: NextRequest,
  props: { params: Promise<{ fieldId: string }> }
) {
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

    const { fieldId } = await props.params;

    const field = await getCustomFieldById(fieldId);
    if (!field) {
      return NextResponse.json(
        { success: false, error: "Custom field not found" },
        { status: 404 }
      );
    }

    const access = await validateProjectAccess(
      field.projectId as ProjectId,
      ctx.user.id as UserId,
      ctx.agentId as AgentId | null, ctx.teamScope
    );
    if (access.error) {
      return NextResponse.json(
        { success: false, error: access.error.message },
        { status: access.error.status }
      );
    }

    const result = await deleteCustomField(fieldId);
    if (!result) {
      return NextResponse.json(
        { success: false, error: "Custom field not found" },
        { status: 404 }
      );
    }

    return NextResponse.json({
      success: true,
      deletedValues: result.deletedValues,
      message: `Custom field "${result.field.name}" deleted`,
    });
  } catch (error) {
    console.error("[MCP Custom Fields] Delete error:", error);
    return NextResponse.json(
      { success: false, error: "Internal server error" },
      { status: 500 }
    );
  }

  })(request)
}

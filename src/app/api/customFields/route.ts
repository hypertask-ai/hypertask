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
  createCustomField,
  deleteCustomField,
  getCustomFieldById,
  getCustomFieldsForProject,
  updateCustomField,
} from "@/utils/controllers/customFields";
import { CustomFieldType } from "@prisma/client";
import {
  customFieldIdSchema,
  customFieldNameSchema,
  customFieldOptionsSchema,
  customFieldTypeNameSchema,
  positiveIntegerIdSchema,
} from "./_lib/schemas";

const createFieldBodySchema = z.object({
  projectId: positiveIntegerIdSchema,
  name: customFieldNameSchema,
  type: customFieldTypeNameSchema,
  options: customFieldOptionsSchema.optional(),
});

const updateFieldBodySchema = z.object({
  fieldId: customFieldIdSchema,
  name: customFieldNameSchema.optional(),
  showInRail: z.boolean({ error: "showInRail must be boolean" }).optional(),
  showInTable: z.boolean({ error: "showInTable must be boolean" }).optional(),
});

const requiredFieldsResponse = () =>
  NextResponse.json(
    { error: "projectId, name, and type are required" },
    { status: 400 }
  );

const fieldIdResponse = () =>
  NextResponse.json({ error: "fieldId required" }, { status: 400 });

export async function GET(request: NextRequest) {
  try {
    const cookieStore = await cookies();
    const userCookie = cookieStore.get("nookies_user");
    const currentUser = await loadCurrentUser(request.headers, true).catch(() => null);
    const { isValid, user } = currentUser
      ? { isValid: true, user: currentUser.user }
      : isValidUser(userCookie?.value);

    if (!isValid || !user) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    const projectIdStr = request.nextUrl.searchParams.get("projectId");
    if (!projectIdStr) {
      return NextResponse.json({ error: "projectId required" }, { status: 400 });
    }

    const projectId = parseInt(projectIdStr);

    const project = await prisma.project.findFirst({
      where: { id: projectId, ...getProjectWhere(user.id) },
      select: { id: true },
    });
    if (!project) {
      return NextResponse.json({ error: "Forbidden" }, { status: 403 });
    }

    const fields = await getCustomFieldsForProject(projectId);
    return NextResponse.json(fields);
  } catch (error) {
    console.error("GET /api/customFields error:", error);
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}

export async function POST(request: NextRequest) {
  try {
    const cookieStore = await cookies();
    const userCookie = cookieStore.get("nookies_user");
    const currentUser = await loadCurrentUser(request.headers, true).catch(() => null);
    const { isValid, user } = currentUser
      ? { isValid: true, user: currentUser.user }
      : isValidUser(userCookie?.value);

    if (!isValid || !user) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    const bodyResult = await readJsonBody<unknown>(request, {
      invalidJson: () => NextResponse.json({ error: "Invalid JSON" }, { status: 400 }),
      invalidObject: requiredFieldsResponse,
    });
    if (!bodyResult.ok) return bodyResult.response;
    const parsed = createFieldBodySchema.safeParse(bodyResult.body);
    if (!parsed.success) return requiredFieldsResponse();
    const { projectId, name, type, options } = parsed.data;

    if (!Object.values(CustomFieldType).includes(type as CustomFieldType)) {
      return NextResponse.json({ error: "Invalid type" }, { status: 400 });
    }

    const project = await prisma.project.findFirst({
      where: { id: projectId, ...getProjectWhere(user.id) },
      select: { id: true },
    });
    if (!project) {
      return NextResponse.json({ error: "Forbidden" }, { status: 403 });
    }

    const field = await createCustomField(
      projectId,
      name,
      type as CustomFieldType,
      options
    );
    return NextResponse.json(field, { status: 201 });
  } catch (error) {
    if (error instanceof CustomFieldValidationError) {
      return NextResponse.json({ error: error.message }, { status: 400 });
    }
    console.error("POST /api/customFields error:", error);
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}

export async function PATCH(request: NextRequest) {
  try {
    const cookieStore = await cookies();
    const userCookie = cookieStore.get("nookies_user");
    const currentUser = await loadCurrentUser(request.headers, true).catch(() => null);
    const { isValid, user } = currentUser
      ? { isValid: true, user: currentUser.user }
      : isValidUser(userCookie?.value);

    if (!isValid || !user) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    const bodyResult = await readJsonBody<unknown>(request, {
      invalidJson: () => NextResponse.json({ error: "Invalid JSON" }, { status: 400 }),
      invalidObject: fieldIdResponse,
    });
    if (!bodyResult.ok) return bodyResult.response;
    const parsed = updateFieldBodySchema.safeParse(bodyResult.body);
    if (!parsed.success) {
      return NextResponse.json(
        { error: parsed.error.issues[0]?.message ?? "fieldId required" },
        { status: 400 }
      );
    }
    const { fieldId, name, showInRail, showInTable } = parsed.data;

    const field = await getCustomFieldById(fieldId);
    if (!field) {
      return NextResponse.json({ error: "Custom field not found" }, { status: 404 });
    }

    const project = await prisma.project.findFirst({
      where: { id: field.projectId, ...getProjectWhere(user.id) },
      select: { id: true },
    });
    if (!project) {
      return NextResponse.json({ error: "Forbidden" }, { status: 403 });
    }

    const updated = await updateCustomField(fieldId, {
      name,
      showInRail,
      showInTable,
    });
    if (!updated) {
      return NextResponse.json({ error: "Custom field not found" }, { status: 404 });
    }

    return NextResponse.json(updated);
  } catch (error) {
    if (error instanceof CustomFieldValidationError) {
      return NextResponse.json({ error: error.message }, { status: 400 });
    }
    console.error("PATCH /api/customFields error:", error);
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}

export async function DELETE(request: NextRequest) {
  try {
    const cookieStore = await cookies();
    const userCookie = cookieStore.get("nookies_user");
    const currentUser = await loadCurrentUser(request.headers, true).catch(() => null);
    const { isValid, user } = currentUser
      ? { isValid: true, user: currentUser.user }
      : isValidUser(userCookie?.value);

    if (!isValid || !user) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    const fieldId = request.nextUrl.searchParams.get("fieldId");
    if (!fieldId) {
      return NextResponse.json({ error: "fieldId required" }, { status: 400 });
    }

    const field = await getCustomFieldById(fieldId);
    if (!field) {
      return NextResponse.json({ error: "Custom field not found" }, { status: 404 });
    }

    const project = await prisma.project.findFirst({
      where: { id: field.projectId, ...getProjectWhere(user.id) },
      select: { id: true },
    });
    if (!project) {
      return NextResponse.json({ error: "Forbidden" }, { status: 403 });
    }

    const result = await deleteCustomField(fieldId);
    if (!result) {
      return NextResponse.json({ error: "Custom field not found" }, { status: 404 });
    }

    return NextResponse.json({ success: true, deletedValues: result.deletedValues });
  } catch (error) {
    console.error("DELETE /api/customFields error:", error);
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}

import type { ProjectId, UserId } from "@/lib/ids";
import { tool } from "ai";
import { z } from "zod";
import prisma from "@/lib/prisma";
import { validateProjectAccess } from "@/lib/mcp/tasks/services";
import { createPage } from "@/utils/controllers/pages/pageService";
import { storedPageContentType } from "@/utils/controllers/pages/standaloneContent";
import { getPageUrl } from "@/app/api/mcp/pages/_lib/routeUtils";
import { withToolErrors } from "@/lib/ai/tools/execution";
import { sanitizeForJson } from "@/lib/ai/tools/helpers";

import type { ToolContext } from "./context";

export function createCreatePageTool(context: ToolContext) {
  const { sendStatus, user, actingAgentId } = context;
  return {
    hypertask_create_page: tool({
      description:
        "Create a long-form page attached to a Hypertask task. Content is treated as Markdown by default, or can be supplied as HTML.",
      inputSchema: z.object({
        task_id: z.coerce.number().int().positive(),
        title: z.string().max(500).optional(),
        content: z.string(),
        content_type: z.enum(["markdown", "html"]).optional(),
        parent_page_id: z.coerce.number().int().positive().optional(),
      }),
      execute: withToolErrors(async (input) => {
        sendStatus("hypertask_create_page");
        const task = await prisma.task.findUnique({
          where: { id: input.task_id },
          select: { projectId: true },
        });
        if (!task) {
          return { success: false, error: "Task not found" };
        }

        const access = await validateProjectAccess(task.projectId as ProjectId, user.id as UserId);
        if (access.error) {
          return { success: false, error: access.error.message };
        }

        const page = await createPage({
          taskId: input.task_id,
          title: input.title,
          content: input.content,
          contentType: await storedPageContentType({
            content: input.content,
            contentType: input.content_type ?? "markdown",
          }),
          parentPageId: input.parent_page_id,
          userId: user.id,
          agentId: actingAgentId,
        });

        return sanitizeForJson({
          success: true,
          page: {
            publicId: page.publicId,
            id: page.id,
            title: page.title,
            version: page.version,
            url: getPageUrl(page.publicId),
          },
        });
      }),
    }),
  };
}

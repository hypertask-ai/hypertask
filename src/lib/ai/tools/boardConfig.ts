import type { ProjectId, UserId } from "@/lib/ids";
import { haiku55ModelEnabled } from "@/app/api/ai/_lib/planGate";
import { tool } from "ai";
import { z } from "zod";
import { assertProjectAccess } from "@/app/api/ai/_lib/customInstructions";
import prisma from "@/lib/prisma";
import { getBoardHygiene } from "@/utils/controllers/projects/hygiene";
import { getProjectWhere } from "@/utils/controllers/projects/getAllIncludes";
import { parseBoardPlaybook } from "@/lib/mcp/boards/playbook";
import { Prisma } from "@prisma/client";
import { getAiModelOptionById } from "@/lib/aiModelOptions";
import { withToolErrors } from "@/lib/ai/tools/execution";
import { sanitizeForJson } from "@/lib/ai/tools/helpers";

import type { ToolContext } from "./context";

export function createBoardConfigTool(context: ToolContext) {
  const { sendStatus, user } = context;
  return {
    hypertask_board_config: tool({
      description:
        "Read or set BOARD-WIDE AI instructions and playbook for an explicit board/project. Use get_hygiene for a read-only board health report, or get_playbook, set_playbook, get_instructions, or set_instructions. Setting either affects every user and agent on that board.",
      inputSchema: z
        .object({
          action: z.enum([
            "get_hygiene",
            "get_playbook",
            "set_playbook",
            "get_instructions",
            "set_instructions",
          ]),
          project_id: z.coerce.number().int().positive(),
          definition_of_done: z
            .array(z.string().max(500))
            .max(50)
            .optional(),
          working_rules: z.string().max(5000).optional(),
          notes: z.string().max(5000).optional(),
          custom_instruction: z
            .string()
            .optional()
            .describe("Required when action is set_instructions."),
          model_selected: z.string().optional(),
        })
        .strict(),
      execute: withToolErrors(async (input) => {
        sendStatus("hypertask_board_config");
        await assertProjectAccess(user.id as UserId, input.project_id as ProjectId);

        if (input.action === "get_hygiene") {
          const report = await getBoardHygiene(input.project_id, user.id, context.actingAgentId, context.teamScope);
          return report
            ? { success: true, projectId: input.project_id, report }
            : { success: false, error: "Project not found or access denied" };
        }

        if (input.action === "get_playbook") {
          const project = await prisma.project.findFirst({
            where: {
              id: input.project_id,
              status: "Normal",
              ...getProjectWhere(user.id),
            },
            select: { id: true, playbook: true },
          });
          if (!project) {
            return {
              success: false,
              error: "Project not found or access denied",
            };
          }

          return sanitizeForJson({
            success: true,
            projectId: project.id,
            playbook: project.playbook ?? null,
          });
        }

        if (input.action === "set_playbook") {
          const parsed = parseBoardPlaybook({
            definition_of_done: input.definition_of_done,
            working_rules: input.working_rules,
            notes: input.notes,
          });
          if (!parsed.ok) {
            return {
              success: false,
              error: parsed.error,
              code: "invalid_field",
              field: "playbook",
            };
          }

          const result = await prisma.project.updateMany({
            where: {
              id: input.project_id,
              status: "Normal",
              ...getProjectWhere(user.id),
            },
            data: { playbook: parsed.value as Prisma.InputJsonValue },
          });
          if (result.count === 0) {
            return {
              success: false,
              error: "Project not found or access denied",
            };
          }

          return {
            success: true,
            projectId: input.project_id,
            playbook: parsed.value,
          };
        }

        if (input.action === "get_instructions") {
          const instruction = await prisma.aI_Custom_Instructions.findFirst({
            relationLoadStrategy: "join",
            where: { projectId: input.project_id },
            include: { attachments: true },
          });

          const haiku55Enabled = await haiku55ModelEnabled(user.id);
          const selected = haiku55Enabled ? getAiModelOptionById(instruction?.model_selected, true) : undefined;
          return sanitizeForJson({ success: true, instruction: instruction && selected ? {
            ...instruction, model_selected: selected.id, source_selected: selected.source,
          } : instruction });
        }

        if (input.custom_instruction === undefined) {
          throw new Error("custom_instruction is required for set_instructions");
        }

        let modelOption;
        if (input.model_selected !== undefined) {
          modelOption = getAiModelOptionById(input.model_selected);
          if (!modelOption) {
            return {
              success: false,
              error: `Unknown model_selected "${input.model_selected}"`,
              details: { field: "model_selected", code: "invalid_value" },
            };
          }
        }

        const existing = await prisma.aI_Custom_Instructions.findFirst({
          where: { projectId: input.project_id },
          select: { id: true },
        });
        const modelData = modelOption
          ? {
            model_selected: modelOption.id,
            source_selected: modelOption.source,
          }
          : {};
        const instruction = existing
          ? await prisma.aI_Custom_Instructions.update({
            relationLoadStrategy: "join",
            where: { id: existing.id },
            data: {
              customInstruction: input.custom_instruction,
              ...modelData,
              lastUpdatedAt: new Date(),
            },
            include: { attachments: true },
          })
          : await prisma.aI_Custom_Instructions.create({
            relationLoadStrategy: "join",
            data: {
              projectId: input.project_id,
              customInstruction: input.custom_instruction,
              ...modelData,
            },
            include: { attachments: true },
          });

        return sanitizeForJson({ success: true, instruction });
      }),
    }),
  };
}

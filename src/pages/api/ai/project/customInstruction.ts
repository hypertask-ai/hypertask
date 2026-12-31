import type { ProjectId, UserId } from "@/lib/ids";
import { getAiDefaultModelContext } from "@/app/api/ai/_lib/byokKeys";
import { getDefaultAiModelOptionForPlan ,
    defaultAiModelOption,
    getAiModelOptionById,
} from "@/lib/aiModelOptions";
import { haiku55ModelEnabled } from "@/app/api/ai/_lib/planGate";
import { reportError } from "@/lib/errors/reportError";
import type { NextApiRequest, NextApiResponse } from 'next'
import prisma from "@/lib/prisma";
import { validateIntegerParam } from '@/utils/helperFunctions/multiPages';
import { getProjectWhere } from '@/utils/controllers/projects/getAllIncludes';
import { getSessionUser } from "@/lib/auth/getSessionUser";
import { reportAiRequestError } from "@/app/api/ai/_lib/aiErrorReport";

export default async function handler(
    req: NextApiRequest,
    res: NextApiResponse
) {

    if (req.method === "GET") {
        const session = await getSessionUser(
          new Headers(req.headers as Record<string, string>)
        );
        if (!session) {
          return res.status(401).json({ message: "Unauthorized" });
        }
        const userId = session.userId;
        try {
            const projectId = validateIntegerParam(req.query.projectId, 'projectId', res);

            if (projectId === null) {
                return res.status(422).json({ message: "Must be an integer" });
            }

            const haiku55EnabledPromise = haiku55ModelEnabled(userId);
            const customInstructions = await prisma.aI_Custom_Instructions.findFirst({
                relationLoadStrategy: "join",
                where: {
                    projectId,
                    project: getProjectWhere(userId),
                },
                include: { attachments: true },
            });

            const haiku55Enabled = await haiku55EnabledPromise;
            const selected = haiku55Enabled ? getAiModelOptionById(customInstructions?.model_selected, true) : undefined;
            return res.status(200).json(customInstructions && selected ? {
                ...customInstructions, model_selected: selected.id, source_selected: selected.source,
            } : customInstructions);
        } catch (error) {
            await reportAiRequestError({
              url: "/api/ai/project/customInstruction",
              stage: "load",
              error,
              });
            console.error("[ai/project/customInstruction] request failed");
            return res.status(500).json(error);
        }
    }

    if (req.method === "DELETE"){
        const session = await getSessionUser(
          new Headers(req.headers as Record<string, string>)
        );
        if (!session) {
          return res.status(401).json({ message: "Unauthorized" });
        }
        const fileId = validateIntegerParam(req.query.fileIdToRemove, 'fileIdToRemove', res);
        const projectId = validateIntegerParam(req.query.projectId, 'projectId', res);

        if (fileId === null || projectId === null) {
            return res.status(422).json({message:"Must be an integer"});
        }

        const attachment = await prisma.attachment.findFirst({
            where: {
                id: fileId,
                AI_Custom_Instructions: {
                    projectId,
                    project: getProjectWhere(session.userId),
                },
            },
            select: { id: true },
        })
        if (!attachment) {
            return res.status(404).json({ message: "Not found" });
        }

        await prisma.attachment.delete({
            where:{
                id:fileId
            }
        })
        return res.status(200).json({message:"Successfully deleted!"})
    }

    else if (req.method === "POST"){
        const session = await getSessionUser(
          new Headers(req.headers as Record<string, string>)
        );
        if (!session) {
          return res.status(401).json({ message: "Unauthorized" });
        }

        try {

            const { projectId, customInstruction, modelSelected, modelOptionId } = req.body
            const haiku55Enabled = await haiku55ModelEnabled(session.userId);
            if (!projectId) return res.status(101).json({ message: "Missing required information" })

            const project = await prisma.project.findFirst({
                where: {
                    id: Number(projectId),
                    ...getProjectWhere(session.userId),
                },
                select: { id: true },
            })
            if (!project) return res.status(404).json({ message: "Project not found" })

            const hasModelSelection =
                typeof modelOptionId === "string" || typeof modelSelected === "string";
            const explicitModelOption = hasModelSelection
                ? getAiModelOptionById(modelOptionId, haiku55Enabled) ??
                  getAiModelOptionById(modelSelected, haiku55Enabled)
                : undefined;
            const defaultContext = hasModelSelection && !explicitModelOption && haiku55Enabled
                ? await getAiDefaultModelContext({ projectId: Number(projectId) as ProjectId, userId: session.userId as UserId }, true)
                : undefined;
            const selectedModelOption = hasModelSelection
                ? explicitModelOption ??
                  (haiku55Enabled ? getDefaultAiModelOptionForPlan(defaultContext?.plan, defaultContext?.hasByok, true, defaultContext?.haikuDefaultEnabled, defaultContext) : defaultAiModelOption)
                : undefined;

            var customInstructions;
            customInstructions = await prisma.aI_Custom_Instructions.findFirst({
                where: {
                    projectId,
                    project: getProjectWhere(session.userId),
                },
                select: { id: true },
            })
            if (!customInstructions) {
                customInstructions = await prisma.aI_Custom_Instructions.create({
                    relationLoadStrategy: "join",
                    data: {
                        projectId,
                        customInstruction,
                        source_selected: selectedModelOption?.source,
                        model_selected: selectedModelOption?.id,
                    },
                    include:{attachments:true}
                })
            }

            else {
                const currentTime = new Date()
                customInstructions = await prisma.aI_Custom_Instructions.update({
                    relationLoadStrategy: "join",
                    where: {
                        id: customInstructions.id,
                    },
                    data: {
                        customInstruction,
                        ...(selectedModelOption
                            ? {
                                source_selected: selectedModelOption.source,
                                model_selected: selectedModelOption.id,
                            }
                            : {}),
                        lastUpdatedAt: currentTime,
                    },
                    include:{
                        attachments:true
                    }
                })
            }


            return res.status(200).json(customInstructions)
        } catch (error) {
            await reportAiRequestError({
              url: "/api/ai/project/customInstruction",
              stage: "update",
              error,
              });
            console.error("[ai/project/customInstruction] request failed")
            return res.status(500).json(error)
        }
    }
}

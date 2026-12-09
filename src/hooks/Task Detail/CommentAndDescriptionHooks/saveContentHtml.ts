import type { Dispatch, SetStateAction } from "react";
import type { THyperMention, TImageMention, TPostFollowerBody } from "@/models/model";
import { resolveAiImageModelMention, resolveAiModelMention } from "@/lib/aiModelOptions";
import { base64ToFile } from "@/utils/api/Task Detail";
import { blobToBase64, embedUrlTitle } from "./saveContentHelpers";

type CollectUrl = (url: string, title: string) => void;
type RelatedTask = { uniqueIndex: string; projectId: string };

export const rewriteProjectSpans = (doc: Document, addUrl: CollectUrl): void => {
  doc.querySelectorAll('span[data-label^="project"]').forEach((spanElement) => {
    try {
      const projectId = spanElement.getAttribute("projectId");
      if (!projectId) return;
      const aElement = doc.createElement("a");
      aElement.innerHTML = spanElement.innerHTML;
      aElement.setAttribute("href", `/project?id=${projectId}`);
      Array.from(spanElement.attributes).forEach((attr) => aElement.setAttribute(attr.name, attr.value));
      spanElement.replaceWith(aElement);
      const url = aElement.getAttribute("href");
      if (url) addUrl(url, aElement.innerHTML);
    } catch (error) {
      console.error("Error processing project span:", error);
    }
  });
};

export const rewriteTaskSpans = (
  doc: Document,
  addUrl: CollectUrl,
  relatedTasks: RelatedTask[],
): void => {
  doc.querySelectorAll('span[data-label="task"]').forEach((spanElement) => {
    try {
      const projectId = spanElement.getAttribute("projectId");
      const index = spanElement.getAttribute("uniqueIndex");
      if (!projectId || !index) return;
      const aElement = doc.createElement("a");
      aElement.innerHTML = spanElement.innerHTML;
      aElement.setAttribute("href", `/detail/project-${projectId}/${index}`);
      Array.from(spanElement.attributes).forEach((attr) => aElement.setAttribute(attr.name, attr.value));
      spanElement.replaceWith(aElement);
      const url = aElement.getAttribute("href");
      if (url) {
        addUrl(url, aElement.innerHTML);
        relatedTasks.push({ uniqueIndex: index, projectId });
      }
    } catch (error) {
      console.error("Error processing task span:", error);
    }
  });
};

export const resolveUserMentions = (
  doc: Document,
  hyperAiId: string,
  taskId: number | undefined,
  haiku55Enabled: boolean,
  followers: TPostFollowerBody[],
): { hyperMention: THyperMention; imageMention: TImageMention } => {
  let hyperMention: THyperMention = undefined;
  let imageMention: TImageMention = undefined;
  let hyperMentionProcessed = false;

  doc.querySelectorAll('[data-label^="name"]').forEach((userSpan) => {
    try {
      const dataLabel = userSpan.getAttribute("data-label");
      if (!dataLabel) return;
      const userIdNum = Number(dataLabel.split("-").at(-1));
      const currentTaskIdNum = Number(taskId);
      if (isNaN(userIdNum) || isNaN(currentTaskIdNum)) return;
      const mentionBody = { userId: userIdNum, currentTaskId: currentTaskIdNum };
      const isHyperMention = String(userIdNum) === String(hyperAiId);

      if (isHyperMention && !hyperMentionProcessed) {
        hyperMentionProcessed = true;
        const hyperMentionSpans = doc.querySelectorAll(`[data-label="name-${hyperAiId}"]`);
        const outsideBlockquote = (span: Element) => !span.closest("blockquote");
        if (Array.from(hyperMentionSpans).some(outsideBlockquote)) {
          hyperMentionSpans.forEach((span) => {
            if (!outsideBlockquote(span)) return;
            const displayName = span.getAttribute("data-id");
            const imageModelMention = resolveAiImageModelMention(displayName);
            const modelMention = resolveAiModelMention(displayName, haiku55Enabled);
            if (imageModelMention) {
              imageMention = { ...mentionBody, modelKey: imageModelMention.key };
            } else if (modelMention) {
              hyperMention = {
                ...mentionBody,
                modelLabel: modelMention.definition.label,
                modelOptionId: modelMention.modelOption.id,
                modelSource: modelMention.modelOption.source,
              };
            } else if (displayName === "HyperAI" && !hyperMention) {
              hyperMention = mentionBody;
            }
          });
        }
        hyperMentionSpans.forEach((span, idx) => span.setAttribute("hyper-index", `${idx}`));
      } else if (!isHyperMention) {
        followers.push(mentionBody);
      }
    } catch (error) {
      console.error("Error processing user mention:", error);
    }
  });

  return { hyperMention, imageMention };
};

export const localizeInlineImages = async (
  imgTags: NodeListOf<HTMLImageElement>,
  addUrl: CollectUrl,
  onProgress?: Dispatch<SetStateAction<number>>,
): Promise<void> => {
  for (const imgTag of imgTags) {
    try {
      const src = imgTag.getAttribute("src");
      if (!src) {
        onProgress?.((prev) => prev + 1);
        continue;
      }
      if (src.startsWith("data:image") || src.startsWith("blob:")) {
        const base64 = src.startsWith("blob:") ? await blobToBase64(src) : src;
        const newUrl = await base64ToFile(base64, "image.png");
        addUrl(src, newUrl.substring(newUrl.lastIndexOf("/") + 1));
        imgTag.setAttribute("src", newUrl);
      } else {
        addUrl(src, src.substring(src.lastIndexOf("/") + 1));
      }
    } catch (error) {
      console.error("Error processing image:", error);
    } finally {
      onProgress?.((prev) => prev + 1);
    }
  }
};

export const addEmbedUrls = (
  embedTags: NodeListOf<HTMLIFrameElement>,
  knownUrls: string[],
  addUrl: CollectUrl,
): void => {
  embedTags.forEach((embed) => {
    try {
      const url = embed.getAttribute("src");
      if (!url || knownUrls.includes(url)) return;
      addUrl(url, embedUrlTitle(url));
    } catch (error) {
      console.error("Error processing embed:", error);
    }
  });
};

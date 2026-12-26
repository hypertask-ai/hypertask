import { useMemo } from "react";
import { useHydrated } from "@/hooks/General/useHydrated";
import { useCommentsContext } from "@/lib/contexts/CommentsContext";
import type { IAttachment } from "@/models/model";
import { convertToPlain } from "@/utils/helperFunctions/helperFunctions";

const MAX_PREVIEW_LENGTH = 150;

const normalizePreviewText = (text: string | undefined) =>
  (text ?? "").replace(/\s+/g, " ").trim();

const getAttachmentPreview = (attachments?: IAttachment[]) => {
  const firstAttachment = attachments?.[0];
  if (!firstAttachment) return "";

  const fileName = normalizePreviewText(firstAttachment.fileName);
  if (fileName) return fileName;

  if (firstAttachment.fileType?.startsWith("image/")) return "Image";
  return "Attachment";
};

const BLOCK_TAG = /<(?=\/?(?:p|div|li|ul|ol|h[1-6]|br|hr|blockquote|pre|t[rdh])\b)/gi;

const separateBlocks = (html: string) => html.replace(BLOCK_TAG, " <");

const stripHtmlFallback = (html: string) => html.split(/<[^>]*>?/).join("");

export const getCollapsedCommentPreview = (
  commentText: string,
  attachments: IAttachment[] | undefined,
  canParseHtml: boolean
) => {
  const separated = separateBlocks(commentText);
  const plainText = normalizePreviewText(
    (canParseHtml ? convertToPlain(separated) : undefined) ?? stripHtmlFallback(separated)
  );

  if (plainText) return plainText.slice(0, MAX_PREVIEW_LENGTH);

  const attachmentPreview = getAttachmentPreview(attachments);
  if (attachmentPreview) return attachmentPreview;

  if (/<img[\s>]/i.test(commentText)) return "Image";
  return "";
};

const CollapsedCommentPreview = () => {
  const { comment } = useCommentsContext();
  const hydrated = useHydrated();

  const preview = useMemo(
    () => getCollapsedCommentPreview(comment.text ?? "", comment.attachments, hydrated),
    [comment.text, comment.attachments, hydrated]
  );

  if (!preview) return null;

  return (
    <span className="min-w-0 overflow-hidden text-ellipsis whitespace-nowrap px-[10px] text-content text-muted-foreground [grid-column:2] [grid-row:1]">
      {preview}
    </span>
  );
};

export default CollapsedCommentPreview;

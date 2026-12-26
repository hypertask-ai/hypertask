import { linkifyHtml } from "@/utils/helperFunctions/linkifyHtml";
import { normalizeRichHtmlForRender } from "@/utils/helperFunctions/normalizeRichHtmlForRender";
import { normalizeImageSourcesInHtml } from "@/utils/helperFunctions/normalizeImageSource";
import { replaceFigmaEmbedsWithPlaceholders } from "@/lib/figma/figmaCard";

export const linkedCommentHtml = (text: string | null | undefined) =>
  linkifyHtml(replaceFigmaEmbedsWithPlaceholders(normalizeImageSourcesInHtml(normalizeRichHtmlForRender(text ?? ""))));

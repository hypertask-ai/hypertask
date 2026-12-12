import { inlineAgentImages, type InlineAgentImageOptions } from "./inlineAgentImages";

export { hostInlineScreenshots } from "./hostInlineScreenshots.server";

export async function inlineAgentImagesForUser(html: string, userId: number, options: Omit<InlineAgentImageOptions, "enabled"> = {}): Promise<string> {
  const embedded = inlineAgentImages(html, { ...options, enabled: true });
  if (embedded === html) return html;
  return embedded;
}

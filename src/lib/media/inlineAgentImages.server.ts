import type { User } from "@prisma/client";
import { inlineAgentImages, type InlineAgentImageOptions } from "./inlineAgentImages";
import { savePictureSizes } from "./savePictureSizes.server";

export { hostInlineScreenshots } from "./hostInlineScreenshots.server";

export async function inlineAgentImagesForUser(html: string, userId: User["id"], options: Omit<InlineAgentImageOptions, "enabled"> = {}): Promise<string> {
  return savePictureSizes(inlineAgentImages(html, { ...options, enabled: true }));
}

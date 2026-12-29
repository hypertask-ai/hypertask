import type { AgentId, TaskId, UserId } from "@/lib/ids";
import type { Agent, User } from "@prisma/client";
import type { AgentTokenTeamScope } from "@/lib/mcp/auth/types";
import prisma from "@/lib/prisma";
import { lockTaskTeamScope, TaskTeamScopeError } from "@/lib/mcp/tasks/agentMutationFence";
import { taskWriteAccessWhere } from "@/utils/controllers/projects/getAllIncludes";
import { parse, HTMLElement } from 'node-html-parser';
import { IUrl } from '@/models/model';
import addIntoTask from '@/utils/controllers/urls/addIntoTask';
import addIntoTaskDesc from '@/utils/controllers/urls/addIntoTaskDesc';

type UrlPrincipal = {
  userId: User["id"];
  agentId?: Agent["id"] | null;
  teamScope?: AgentTokenTeamScope | null;
};

const PLAIN_TEXT_URL_REGEX = /https?:\/\/[^\s<>"']+/g;

function stripTrailingPunctuation(url: string): string {
  return url.replace(/[.,;:!?)}\]]+$/, '');
}

function getEmbedTitle(url: string): string {
  let title = 'Embedded Content';

  try {
    const urlObj = new URL(url);

    if (urlObj.hostname.includes('figma.com')) {
      const embedTitle = urlObj.searchParams.get('embed_title');
      title = embedTitle
        ? `Figma Embed: ${decodeURIComponent(embedTitle).replace(/\s+/g, ' ').trim()}`
        : 'Figma Design';
    } else if (urlObj.hostname.includes('loom.com')) {
      const videoId = url.split('/').filter(Boolean).pop()?.split('?')[0];
      title = `Loom Recording: ${videoId}`;
    } else if (urlObj.hostname.includes('youtube.com')) {
      const videoId =
        urlObj.searchParams.get('si')?.split('-')[0] || url.split('/').pop();
      title = `YouTube Video: ${videoId}`;
    }
  } catch (error) {
    console.warn("[extractUrlsFromContent] Could not read the embed title", error instanceof Error ? error.name : "unknown");
  }

  return title;
}

function filenameFromUrl(url: string): string {
  try {
    const pathname = new URL(url, 'http://localhost').pathname;
    const segment = pathname.substring(pathname.lastIndexOf('/') + 1);
    return segment || url;
  } catch {
    return url;
  }
}

export function mergeUrls(...lists: IUrl[][]): IUrl[] {
  const seen = new Set<string>();
  const merged: IUrl[] = [];

  for (const list of lists) {
    for (const item of list) {
      if (!item.urlString || seen.has(item.urlString)) continue;
      seen.add(item.urlString);
      merged.push(item);
    }
  }

  return merged;
}

export function buildMcpImageUrls(images: string[], taskId: number): IUrl[] {
  return images.map((imageUrl: string) => {
    let fileType = 'image/jpeg';
    let fileName = `image-${Date.now()}.jpg`;

    try {
      const urlPath = new URL(imageUrl).pathname;
      const extension = urlPath.split('.').pop()?.toLowerCase() || 'jpg';

      const mimeTypeMap: Record<string, string> = {
        jpg: 'image/jpeg',
        jpeg: 'image/jpeg',
        png: 'image/png',
        gif: 'image/gif',
        webp: 'image/webp',
        svg: 'image/svg+xml',
        bmp: 'image/bmp',
      };

      fileType = mimeTypeMap[extension] || 'image/jpeg';
      fileName = `image-${Date.now()}.${extension}`;
    } catch (error) {
      console.warn("[extractUrlsFromContent] Could not read the image type", error instanceof Error ? error.name : "unknown");
    }

    return {
      urlString: imageUrl,
      TaskId: taskId,
      Attachment: true,
      attachmentType: fileType,
      title: fileName,
    };
  });
}

export function extractUrlsFromContent(text: string, taskId: number): IUrl[] {
  const uniqueUrls: IUrl[] = [];
  const urlsArray: string[] = [];

  const addUrlIfUnique = (url: string, title: string) => {
    if (!url || urlsArray.includes(url)) return;
    uniqueUrls.push({
      TaskId: taskId,
      urlString: url,
      title: title.length > 0 ? title : url,
    });
    urlsArray.push(url);
  };

  const html = text || '';
  const root = parse(html, {
    lowerCaseTagName: false,
  });

  root.querySelectorAll('span[data-label^="project"]').forEach((spanElement) => {
    const projectId = spanElement.getAttribute('projectId');
    if (!projectId) return;
    addUrlIfUnique(`/project?id=${projectId}`, spanElement.innerText || spanElement.text);
  });

  root.querySelectorAll('span[data-label="task"]').forEach((spanElement) => {
    const projectId = spanElement.getAttribute('projectId');
    const index = spanElement.getAttribute('uniqueIndex');
    if (!projectId || !index) return;
    addUrlIfUnique(
      `/detail/project-${projectId}/${index}`,
      spanElement.innerText || spanElement.text
    );
  });

  root.querySelectorAll('a').forEach((anchor: HTMLElement) => {
    const url = anchor.getAttribute('href');
    if (url) {
      addUrlIfUnique(url, anchor.innerText || anchor.text);
    }
  });

  root.querySelectorAll('img').forEach((img) => {
    const src = img.getAttribute('src');
    if (src) {
      addUrlIfUnique(src, filenameFromUrl(src));
    }
  });

  root.querySelectorAll('iframe').forEach((embed) => {
    const url = embed.getAttribute('src');
    if (url) {
      addUrlIfUnique(url, getEmbedTitle(url));
    }
  });

  const plainMatches = html.match(PLAIN_TEXT_URL_REGEX) ?? [];
  for (const match of plainMatches) {
    addUrlIfUnique(stripTrailingPunctuation(match), stripTrailingPunctuation(match));
  }

  return uniqueUrls;
}

export async function persistUrlsForComment(
  text: string,
  taskId: number,
  commentId: number,
  method: 'POST' | 'PUT',
  extraUrls: IUrl[] = [],
  principal?: UrlPrincipal,
): Promise<void> {
  const planLimitContext = principal ? {
    actorUserId: principal.userId, agentId: principal.agentId, entryPoint: "task-content.attachments",
  } : undefined;
  const extracted = extractUrlsFromContent(text, taskId);
  const urlsToAdd = mergeUrls(extracted, extraUrls);

  if (urlsToAdd.length === 0) return;

  if (principal?.teamScope != null) {
    await prisma.$transaction(async (tx) => {
      await lockTaskTeamScope(tx, taskId as TaskId, principal.userId as UserId, principal.agentId as AgentId | null | undefined, principal.teamScope);
      if (!await tx.comment.findFirst({ where: { id: commentId, taskId, task: { project: taskWriteAccessWhere(principal.userId, principal.agentId, principal.teamScope) } }, select: { id: true } })) throw new TaskTeamScopeError();
      await addIntoTask(urlsToAdd.map((url) => ({ ...url, TaskId: taskId })), commentId, method, tx, planLimitContext);
    });
    return;
  }
  await addIntoTask(urlsToAdd, commentId, method, prisma, planLimitContext);
}

export async function persistUrlsForDescription(
  text: string,
  taskId: number,
  extraUrls: IUrl[] = [],
  principal?: UrlPrincipal,
): Promise<void> {
  const planLimitContext = principal ? {
    actorUserId: principal.userId, agentId: principal.agentId, entryPoint: "task-content.attachments",
  } : undefined;
  const extracted = extractUrlsFromContent(text, taskId);
  const urlsToAdd = mergeUrls(extracted, extraUrls);

  if (urlsToAdd.length === 0) return;

  if (principal?.teamScope != null) {
    await prisma.$transaction(async (tx) => {
      await lockTaskTeamScope(tx, taskId as TaskId, principal.userId as UserId, principal.agentId as AgentId | null | undefined, principal.teamScope);
      await addIntoTaskDesc(urlsToAdd.map((url) => ({ ...url, TaskId: taskId })), taskId, 'PUT', tx, planLimitContext);
    });
    return;
  }
  await addIntoTaskDesc(urlsToAdd, taskId, 'PUT', prisma, planLimitContext);
}

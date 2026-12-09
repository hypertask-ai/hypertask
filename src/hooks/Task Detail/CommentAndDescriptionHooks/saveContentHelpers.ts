import type {
  IAttachment,
  IComment,
  ITask,
  IUrl,
  NavigateToNextTaskParams,
  RedirectAPIParams,
  TPostFollowerBody,
} from "@/models/model";
import { measuredSizeNumber, measuredSizeString } from "@/lib/attachments/measuredSize";

export const buildDescriptionAttachments = (
  attachments: any[] | undefined,
  taskId: number,
  descriptionId: string,
  timenow: number,
) => {
  var AttachmentUrls: IUrl[] = [];
  var AttachmentObjectsToPush: IAttachment[] = [];

  if (attachments) {
    const attachmentsToUpload = attachments.filter(
      (item) => !(item.id > -1)
    );
    const previousAttachments: any[] = attachments.filter((attachment) =>
      attachment.id > -1 ? attachment : null
    );

    if (previousAttachments || attachmentsToUpload) {
      attachmentsToUpload.forEach((attch, index) => {
        if (attch) {
          let urlToAdd: IUrl = {
            TaskId: taskId,
            urlString: attch.source as string,
            Attachment: true,
            title: attch.name,
            attachmentType: attch.type,
            fileSize: measuredSizeNumber(attch.size),
          };
          AttachmentObjectsToPush.push({
            id: index,
            createdAt: timenow,
            fileType: attch.type,
            fileSource: attch.source as string,
            fileName: attch.name,
            fileSize: measuredSizeString(attch.size),
            descriptionId: descriptionId,
            taskId: taskId,
          });
          AttachmentUrls.push(urlToAdd);
        }
      });

      previousAttachments.forEach((attachment, index) => {
        let urlToAdd: IUrl = {
          TaskId: taskId,
          urlString: attachment.source as string,
          Attachment: true,
          title: attachment.name,
          attachmentType: attachment.type,
          fileSize: measuredSizeNumber(attachment.size ?? attachment.fileSize),
        };
        AttachmentUrls.push(urlToAdd);
        AttachmentObjectsToPush.push({
          id: index,
          createdAt: timenow,
          fileType: attachment.type,
          fileSource: attachment.source,
          fileName: attachment.name,
          fileSize: measuredSizeString(attachment.size ?? attachment.fileSize),
          descriptionId: descriptionId,
          taskId: taskId,
        });
      });
    }
  }
  return { AttachmentUrls, AttachmentObjectsToPush };
};

export const buildCommentAttachment = (
  newAtt: any,
  index: number,
  commentId: number,
  taskId: number,
  timenow: number,
) => {
  let urlToAdd: IUrl = {
    TaskId: taskId,
    urlString: newAtt.source as string,
    Attachment: true,
    title: newAtt.name,
    attachmentType: newAtt.type,
    fileSize: measuredSizeNumber(newAtt.size),
  };
  const attachment: IAttachment = {
    id: index,
    createdAt: timenow,
    fileType: newAtt.type,
    fileSource: newAtt.source as string,
    fileName: newAtt.name,
    fileSize: measuredSizeString(newAtt.size),
    commentId,
    taskId: taskId,
  };
  return { urlToAdd, attachment };
};

export const saveContentTaskIds = (currentTask: ITask) => (
  [
    currentTask.id,
    currentTask.parentTask?.id,
    ...(currentTask.subTasks || []).flatMap((item) => item.id),
    ...(currentTask.relatedFromTasks || []).flatMap(
      (item) => item.targetTask?.id
    ),
    ...(currentTask.relatedToTasks || []).flatMap(
      (item) => item.sourceTask?.id
    ),
  ].filter(Boolean)
);

export const saveContentNavigation = (
  inbox: boolean,
  movetonext: boolean,
  inboxFlow: RedirectAPIParams["inboxFlow"],
  markAsDone: RedirectAPIParams["markAsDone"],
  taskStatus: RedirectAPIParams["taskStatus"],
): NavigateToNextTaskParams => ({
  archiveNotification: inbox,
  shouldNavigate: movetonext,
  remindMe: movetonext ? false : undefined,
  force: movetonext ? "forceNavigate" : undefined,
  inboxFlow,
  markAsDone,
  taskStatus,
});

export const uniqueSaveContentFollowers = (followers: TPostFollowerBody[]) =>
  followers.filter(
    (x, index, self) =>
      index === self.findIndex((y) => y.userId === x.userId)
  );

export const savedCommentAttachmentFields = (attachments: IAttachment[]) =>
  attachments.map(
    ({ fileType, fileSource, fileName, fileSize }) => ({
      fileType,
      fileSource,
      fileName,
      fileSize,
    }),
  );

export const blobToBase64 = async (url: string): Promise<string> => {
  try {
    const response = await fetch(url);
    if (!response.ok) {
      throw new Error(`Failed to fetch blob: ${response.statusText}`);
    }
    const blob = await response.blob();
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onerror = reject;
      reader.onloadend = () => resolve(reader.result as string);
      reader.readAsDataURL(blob);
    });
  } catch (error) {
    console.error("Error converting blob to base64:", error);
    throw error;
  }
};

const matchesHost = (url: string, allowedHosts: readonly string[]): boolean => {
  try {
    const host = new URL(url).hostname.toLowerCase();
    return allowedHosts.some(
      (domain) => host === domain || host.endsWith(`.${domain}`),
    );
  } catch {
    return false;
  }
};

export const embedUrlTitle = (url: string): string => {
  let title = "Embedded Content";
  try {
    const urlObj = new URL(url);
    if (matchesHost(url, ["figma.com"])) {
      const embedTitle = urlObj.searchParams.get("embed_title");
      title = embedTitle
        ? `Figma Embed: ${decodeURIComponent(embedTitle).replace(/\s+/g, " ").trim()}`
        : "Figma Design";
    } else if (matchesHost(url, ["loom.com"])) {
      const videoId = url.split("/").filter(Boolean).pop()?.split("?")[0];
      title = `Loom Recording: ${videoId}`;
    } else if (matchesHost(url, ["youtube.com"])) {
      const videoId = urlObj.searchParams.get("si")?.split("-")[0] || url.split("/").pop();
      title = `YouTube Video: ${videoId}`;
    }
  } catch (urlError) {
    console.error("Error parsing embed URL:", urlError);
  }
  return title;
};

export const collectAnchorUrls = (anchors: NodeListOf<HTMLAnchorElement>) =>
  Array.from(anchors).flatMap((anchor) => {
    try {
      const url = anchor.getAttribute("href");
      return url ? [{ url, title: anchor.innerText }] : [];
    } catch (error) {
      console.error("Error processing anchor:", error);
      return [];
    }
  });

export const agentMentionIds = (doc: Document, taskId: number | undefined): string[] => {
  const ids: string[] = [];
  const seen = new Set<string>();
  doc.querySelectorAll('[data-label^="agent"]').forEach((agentSpan) => {
    try {
      const dataLabel = agentSpan.getAttribute("data-label");
      if (!dataLabel) return;
      const agentId = dataLabel.startsWith("agent-") ? dataLabel.slice("agent-".length) : undefined;
      if (!agentId || !taskId || seen.has(agentId)) return;
      seen.add(agentId);
      ids.push(agentId);
    } catch (error) {
      console.log("🚀 ~ processHtml ~ error processing agent mentions:", error);
    }
  });
  return ids;
};

export const commentAttachmentUrls = (attachments: any[], taskId: number): IUrl[] =>
  attachments.map((attachment) => ({
    TaskId: taskId,
    urlString: attachment.fileSource,
    Attachment: true,
    title: attachment.fileName,
    fileSize: measuredSizeNumber(attachment.fileSize),
  }));

export const commentStackMap = (comments: any[], currentUserId: any, stack: any) => {
  const map: any = {};
  comments.slice(0, -1).forEach((item: IComment, index: number) => {
    map[index] = item.seen?.includes(currentUserId) ? stack : false;
  });
  return map;
};

export const descriptionUpdateCommentEntry = (
  newComment: any,
  taskId: number | undefined,
  currentUser: any,
) => ({
  ...newComment,
  text: "",
  taskId,
  activity: {
    type: "TaskDescriptionUpdate",
    data: {
      fromUserId: currentUser?.id,
      fromUserDisplayName: currentUser?.displayName ?? "",
      fromUser: currentUser,
    },
  },
  creator: {
    displayName: currentUser.displayName,
    photoURL: currentUser.photoURL,
    id: currentUser.id,
  },
  createdAt: new Date(),
});

export const createdCommentEntry = (
  comment: any,
  text: string,
  currentUser: any,
  attachments: any[],
) => ({
  ...comment,
  text,
  creator: {
    displayName: currentUser.displayName,
    photoURL: currentUser.photoURL,
    id: currentUser.id,
  },
  attachments,
});

export const commentUpdatePayload = (
  text: string,
  currentUser: any,
  commentId: string,
  taskId: number,
  attachments: any[],
  replaceAttachments: boolean,
) => ({
  text,
  creatorId: currentUser?.id,
  commentId,
  taskId,
  attachments: replaceAttachments ? savedCommentAttachmentFields(attachments) : undefined,
  replaceAttachments,
});

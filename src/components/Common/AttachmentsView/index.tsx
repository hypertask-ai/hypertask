"use client";

import React, { useState, useEffect } from "react";
import "@/styles/AttachmentView.scss";
import { IAttachment, TCarousalItems } from "@/models/model";
import { Paperclip } from "lucide-react";
import { isBrowserRenderableImage } from "@/lib/media/browserRenderableImage";
import { attachmentDisplaySrc, heicPreviewUrl } from "@/lib/media/heicPreview";
import { useFlag } from "@/hooks/useFlag";
import { HTPR_9830_TABULAR_CHROME_STABILITY_FLAG } from "@/lib/flags/definitions/htpr-9830-tabular-chrome-stability";

interface IProps {
  attachments: IAttachment[];
  active: boolean;
  setCarousalItems?: React.Dispatch<React.SetStateAction<TCarousalItems>>;
  compact?: boolean;
  alignEnd?: boolean;
}

const AttachmentView = (props: IProps) => {
  const compact = Boolean(props.compact);
  const steadyThumb = useFlag(HTPR_9830_TABULAR_CHROME_STABILITY_FLAG);
  const [unrenderable, setUnrenderable] = useState<Set<string>>(new Set());
  const markUnrenderable = (source: string) =>
    setUnrenderable((previous) =>
      previous.has(source) ? previous : new Set(previous).add(source)
    );
  const [attachments, setAttachments] = useState<IAttachment[]>(
    props.attachments ?? []
  );

  useEffect(() => {
    setAttachments(props.attachments);
  }, [props.attachments]);

  const showModalAttachment = (attachmentIndex: number) => {
    props.setCarousalItems &&
      props.setCarousalItems({
        attachments: attachments,
        currentIndex: attachmentIndex,
      });
    document.getElementById("carousel-container")?.focus();
  };

  return (
    <>
      {attachments?.length > 0 && (
        <div
          className={`main-attachment-container mx-0 flex flex-wrap ${
            compact
              ? `bg-transparent gap-2 mb-2 ${props.alignEnd ? "justify-end" : "justify-start"}`
              : "bg-comment-description gap-2"
          }`}
        >
          {attachments?.map((attachment, index) => {
            const displaySrc = attachmentDisplaySrc(
              attachment?.fileSource,
              attachment?.fileType,
              attachment?.fileName
            );
            const hasPreview =
              heicPreviewUrl(
                attachment?.fileSource,
                attachment?.fileType,
                attachment?.fileName
              ) !== null;
            const isImage =
              (isBrowserRenderableImage(
                attachment?.fileType,
                attachment?.fileName
              ) ||
                hasPreview) &&
              !unrenderable.has(attachment?.fileSource);
            if (compact) {
              return (
                <div
                  className="relative z-0 h-fit w-[60px] max-w-[60px] cursor-pointer items-end"
                  key={index}
                >
                  <div
                    onClick={() => showModalAttachment(index)}
                    className="attachment-tile flex min-h-0 min-w-0 w-full flex-col items-center justify-start rounded-md border border-comment-description-border bg-comment-description p-1 text-white-black hover:bg-hoverCardBackground"
                  >
                    <div className="flex h-[52px] w-[52px] shrink-0 items-center justify-center rounded-md bg-comment-description">
                      {isImage ? (
                        <img
                          className="h-full w-full rounded-md object-contain"
                          src={displaySrc}
                          width={steadyThumb ? 52 : undefined}
                          height={steadyThumb ? 52 : undefined}
                          alt={attachment.fileName}
                          onError={() => markUnrenderable(attachment.fileSource)}
                        />
                      ) : (
                        <Paperclip size={18} className="text-display text-heading" strokeWidth={1.75} />
                      )}
                    </div>
                    <span
                      className="mt-1 w-full min-w-0 max-w-full shrink-0 break-words px-0.5 py-0 text-center text-micro font-normal leading-tight [display:-webkit-box] [-webkit-box-orient:vertical] [-webkit-line-clamp:2] overflow-hidden"
                      title={attachment.fileName}
                    >
                      {attachment.fileName}
                    </span>
                  </div>
                </div>
              );
            }
            return (
              <div
                className="cursor-pointer  mb-2 relative z-0 w-max-[60px]  h-max-[60px] h-fit items-end"
                key={index}
              >
                <div
                  onClick={() => showModalAttachment(index)}
                  className="attachment-tile flex h-full w-full flex-col items-center justify-end rounded-md border border-comment-description-border bg-comment-description p-2 text-white-black hover:bg-hoverCardBackground"
                >
                  <div
                    className={`grid bg-comment-description ${isImage ? "p-1" : "p-4"}`}
                  >
                    {isImage ? (
                      <img
                        style={{ height: "68px", width: "68px" }}
                        className="object-cover rounded-md"
                        src={displaySrc}
                        alt={attachment.fileName}
                        onError={() => markUnrenderable(attachment.fileSource)}
                      />
                    ) : (
                      <Paperclip size={18} className="text-heading text-center rounded-md" strokeWidth={1.75} />
                    )}
                  </div>
                  <span className="attachment-tile-name line-clamp-1 h-[30px] w-[60px] overflow-hidden py-2 text-center text-dense text-white-black">
                    {attachment.fileName}
                  </span>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </>
  );
};

export default AttachmentView;

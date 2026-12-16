import { memo, useContext, useEffect, useMemo, useRef, useState } from "react";
import dynamic from "next/dynamic";
import styles from "@/styles/tiptap.module.scss";
import { useRecoilState } from "@/lib/state";
import { currentUserAtom } from "@/store";
import { MobileViewContext } from "@/lib/contexts/mobileContext";


import { IAttachment } from "@/models/model";
import { cn } from "@/utils/undoActions/helperFuncs";
import { linkifyHtml } from "@/utils/helperFunctions/linkifyHtml";
import { sanitizeAiHtml } from "@/utils/helperFunctions/sanitizeHtml";
import { useRouter, useSearchParams } from "next/navigation";
import { HighlightMenu } from "../ContextMenu";

import QuoteButton from "../ContextMenu/QuoteButton";
import { useGifPlayback } from "@/hooks/General/useGifPlayback";
import CommentTldr from "./CommentTldr";
import { normalizeRichHtmlForRender } from "@/utils/helperFunctions/normalizeRichHtmlForRender";
import { normalizeImageSourcesInHtml } from "@/utils/helperFunctions/normalizeImageSource";
import { replaceFigmaEmbedsWithPlaceholders } from "@/lib/figma/figmaCard";
import { hydrateFigmaCards } from "@/components/RTE/Extensions/FigmaTiptap/figmaCardElement";
import { useFlag } from "@/hooks/useFlag";
import { HTPR_10181_FIGMA_CARDS_OPEN_FLAG } from "@/lib/flags/definitions/htpr-10181-figma-cards-open";
import {
  isInternalTaskDetailHref,
  preserveInboxFlowOnTaskHref,
  shouldFollowLinkNatively,
} from "@/lib/taskDetailInboxFlow";

export const generateAttachmentFromImgEl = (
  img: HTMLImageElement,
  idx: number
) => {
  return {
    id: idx + 1,
    createdAt: -1,
    fileType: "image/png",
    taskId: 1,
    fileSource: img.src,
    fileName: "Image.png",
  };
};
// eslint-disable-next-line react/display-name
export const InnerHTMLComment = memo(
  ({
    commentText,
    id,
    stackedStyle,
    attachmentsFromParent,
    classNameProp,
    commentCreator,
    isStacked,
    summary,
    setCarousalItems,
    allowQuote = true,
  }: any) => {
    const [currentUser, _setCurrentUser] = useRecoilState(currentUserAtom);
    const figmaCardsOpen = useFlag(HTPR_10181_FIGMA_CARDS_OPEN_FLAG);
    const mbl = useContext(MobileViewContext);
    const router = useRouter();
    const inboxFlow = useSearchParams()?.get("inboxFlow");

    const [isModalOpen, setIsModalOpen] = useState(false);
    const [attachments, setAttachments] = useState<IAttachment[]>([]);
    const [currIdx, setcurrentIdx] = useState(0);

    const divRef = useRef<HTMLDivElement>(null);
    const gifContainerRef = useRef<HTMLDivElement>(null);

    const linkifiedHtml = useMemo(
      () =>
        linkifyHtml(
          replaceFigmaEmbedsWithPlaceholders(
            normalizeImageSourcesInHtml(
              normalizeRichHtmlForRender(commentText ?? ""),
            ),
          ),
        ),
      [commentText],
    );
    const renderedHtml = sanitizeAiHtml(
      figmaCardsOpen
        ? replaceFigmaEmbedsWithPlaceholders(linkifiedHtml, {
            standaloneLinks: true,
          })
        : linkifiedHtml,
    );
    useEffect(() => {
      const root = divRef.current;
      if (!root || !renderedHtml.includes("data-figma-card-url")) return;
      return figmaCardsOpen
        ? hydrateFigmaCards(root, { openFileLinks: true })
        : hydrateFigmaCards(root);
    }, [renderedHtml, figmaCardsOpen]);
    const { control: gifPlaybackControl } = useGifPlayback(
      gifContainerRef,
      renderedHtml,
    );

    const toggleModal = () => {
      setIsModalOpen(!isModalOpen);
    };
    const handleClick = (event: React.MouseEvent<HTMLDivElement>) => {
      const target = event.target as HTMLElement;
      if (target && target.tagName === "IMG") {
        const images = Array.from(
          divRef.current?.querySelectorAll("img") || []
        );
        const clickedImageIndex = images.findIndex((img) => img === target);

        setcurrentIdx(clickedImageIndex);
        const inlineImages = images.map((img, idx) =>
          generateAttachmentFromImgEl(img, idx)
        );
        setAttachments([...inlineImages, ...(attachmentsFromParent ?? [])]);
        setCarousalItems && setCarousalItems({
          attachments: [...inlineImages, ...(attachmentsFromParent ?? [])],
          currentIndex: clickedImageIndex,
        });
      } else if (target && target.tagName === "A") {
        const href = target.getAttribute("href");

        if (href && isInternalTaskDetailHref(href)) {
          if (shouldFollowLinkNatively(event)) return;
          event.preventDefault();
          router.push(preserveInboxFlowOnTaskHref(href, inboxFlow));
        } else target.setAttribute("target", "_blank");
      }
    };

    return (
      <>
        <div ref={gifContainerRef} className={cn("relative", !mbl && stackedStyle)}>
          {!isStacked && summary && <CommentTldr summary={summary} />}
          <div
            ref={divRef}
            onClick={handleClick}
            className={cn(
              classNameProp,
              mbl
                ? ` ${commentCreator?.id === currentUser?.id ? "" : ""}
          text-white-black
          ${isStacked ? "line-clamp-3" : ""}
          ${styles.editorContainer} ${styles.customLineBreak}`
                : `
             ${styles.ProseMirror} w-full text-white-black
              max-w-[85cqw] @lg:max-w-[650px] break-words
             ${styles.editorContainer} ${styles.customLineBreak}`
            )}
            id={id}
            dangerouslySetInnerHTML={{ __html: renderedHtml }}
          ></div>
          {gifPlaybackControl}
        </div>
        {allowQuote && (
          <HighlightMenu
            target={divRef}
            allowedPlacements={["top", "bottom"]}
            menu={({ selectedText = "", selectedHtml }) => (
              <>
                <QuoteButton selection={selectedHtml ?? ""} creator={commentCreator}/>
              </>
            )}
          />
        )}
      </>
    );
  }
);

export default InnerHTMLComment;

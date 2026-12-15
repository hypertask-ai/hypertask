/* eslint-disable react/display-name */
import { memo,  useRef, useState, useContext, useMemo, useEffect } from "react";
import dynamic from "next/dynamic";
import styles from '@/styles/tiptap.module.scss'
const AttachmentCarousel = dynamic(()=>import("@/components/Common/AttachmentsView/AttachmentsCarousel"),{ssr:false})
import { IAttachment, IUser, TCarousalItems } from "@/models/model";
import { useRouter, useSearchParams } from "next/navigation";
import { generateAttachmentFromImgEl } from "../CommentContainer/InnerHTMLComment";
import { HighlightMenu } from "../ContextMenu";
import QuoteButton from "../ContextMenu/QuoteButton";
import { MobileViewContext } from "@/lib/contexts/mobileContext";
import { cn } from "@/utils/undoActions/helperFuncs";
import { useGifPlayback } from "@/hooks/General/useGifPlayback";
import { normalizeRichHtmlForRender } from "@/utils/helperFunctions/normalizeRichHtmlForRender";
import { normalizeImageSourcesInHtml } from "@/utils/helperFunctions/normalizeImageSource";
import { linkifyHtml } from "@/utils/helperFunctions/linkifyHtml";
import { replaceFigmaEmbedsWithPlaceholders, replaceStandaloneFigmaFileLinksWithPlaceholders } from "@/lib/figma/figmaCard";
import { hydrateFigmaCards } from "@/components/RTE/Extensions/FigmaTiptap/figmaCardElement";
import { useFlag } from "@/hooks/useFlag";
import { HTPR_10181_FIGMA_CARDS_OPEN_FLAG } from "@/lib/flags/definitions/htpr-10181-figma-cards-open";
import { sanitizeDescriptionHtml } from "@/utils/helperFunctions/sanitizeHtml";
import {
  isInternalTaskDetailHref,
  preserveInboxFlowOnTaskHref,
  shouldFollowLinkNatively,
} from "@/lib/taskDetailInboxFlow";

interface IInnerHTMLDescription{
    descriptionText?:string,
    id:string,
    attachmentsFromProps:IAttachment[]
    allowQuote?:boolean;
    className?: string;
    setCarousalItems?: React.Dispatch<React.SetStateAction<TCarousalItems>>
    taskCreator?: IUser
    }
    const mobileDescriptionPlaceHolder = `<div class='text-[#AEB4BC]'><h2 class="text-subheading font-bold">Add Description</h2><p>Tip: Double tap to edit</p></div>`
    const desktopDescriptionPlaceHolder = `<div class='text-[#AEB4BC]'><h2>Add Description</h2><p>Tip: Hit ENTER to edit mode or CTRL+D to jump here</p></div>`
    
const InnerHTMLDescription = memo(({  descriptionText, id,attachmentsFromProps, allowQuote, className, setCarousalItems, taskCreator }:IInnerHTMLDescription) => {
    const emptyDescriptions = ["<html><head></head><body><p></p></body></html>", "<p></p>", "", "<html><head></head><body></body></html>"]
    const _mbl = useContext(MobileViewContext);
    const figmaCardsOpen = useFlag(HTPR_10181_FIGMA_CARDS_OPEN_FLAG);
    const currentDescriptionPlaceHolder = useMemo(()=>{
        if (_mbl){
            return mobileDescriptionPlaceHolder
        }
        else return desktopDescriptionPlaceHolder
    },[_mbl])
    const normalizedDescription = useMemo(
      () => {
        const withLinks = linkifyHtml(normalizeImageSourcesInHtml(
          normalizeRichHtmlForRender(descriptionText ?? ""),
        ));
        const withCards = figmaCardsOpen
          ? replaceFigmaEmbedsWithPlaceholders(withLinks, { standaloneLinks: true })
          : withLinks;
        return sanitizeDescriptionHtml(withCards);
      },
      [descriptionText, figmaCardsOpen],
    );
    const textToShow = (normalizedDescription.length===0 || emptyDescriptions.includes(normalizedDescription))?currentDescriptionPlaceHolder:normalizedDescription
    const [isModalOpen, setIsModalOpen] = useState(false);
    const [attachments, setAttachments] = useState<IAttachment[]>([]);
    const [currIdx, setcurrentIdx] = useState(0);
    
    const router = useRouter();
    const inboxFlow = useSearchParams()?.get("inboxFlow");

    const divRef = useRef<HTMLDivElement>(null);
    const gifContainerRef = useRef<HTMLDivElement>(null);
    const { control: gifPlaybackControl } = useGifPlayback(
        gifContainerRef,
        textToShow,
    );
    useEffect(() => {
      const root = divRef.current;
      if (!root || !figmaCardsOpen || !normalizedDescription.includes("data-figma-card-url")) return;
      return hydrateFigmaCards(root, { openFileLinks: true });
    }, [normalizedDescription, figmaCardsOpen]);

    const toggleModal = () => {
      setIsModalOpen(!isModalOpen);
    };

    const handleClick = (event: React.MouseEvent<HTMLDivElement>) => {
        const target = event.target as HTMLElement;
        if (target && target.tagName === 'IMG') {
            const images = Array.from(divRef.current?.querySelectorAll('img') || []);
            const clickedImageIndex = images.findIndex(img => img === target);

            setcurrentIdx(clickedImageIndex)
            const inlineImages = images.map((img,idx)=>(generateAttachmentFromImgEl(img,idx))) 
            setAttachments([...inlineImages,...attachmentsFromProps??[]]);
            setCarousalItems && setCarousalItems({
                attachments: [...inlineImages,...attachmentsFromProps??[]],
                currentIndex: clickedImageIndex,
              })
        }
        else if (target && target.tagName === 'A') {
      
            const href = target.getAttribute('href');
            
            if (href && isInternalTaskDetailHref(href)) {
                if (shouldFollowLinkNatively(event)) return;
                event.preventDefault()
                router.push(preserveInboxFlowOnTaskHref(href, inboxFlow))
                
            }
            else target.setAttribute('target', '_blank');
          };
    };

    return (
        <>
            <div className={`flex flex-col ${styles.hellow}`}>
                
                <div ref={gifContainerRef} className="relative">
                    <div
                    ref={divRef}
                    onClick={handleClick}
                    className={ cn(`
                        my-[8px]
                        text-white-black
                        min-h-[106px]
                        @sm:text-emphasis @xs:text-content
                        ${styles.ProseMirror}
                        max-w-[85cqw] @lg:max-w-[650px] break-words
                        ${styles.editorContainer} ${styles.customLineBreak}`, className)}
                      id={id}

                      dangerouslySetInnerHTML={{__html:textToShow??""}}>
                    </div>
                    {gifPlaybackControl}
                </div>
            </div>
           {allowQuote && allowQuote === true && taskCreator && <HighlightMenu
                target={divRef}
                allowedPlacements={["top", "bottom"]}
                menu={({ selectedText = "", selectedHtml}) => (
                <>
                    <QuoteButton selection={selectedHtml??""} creator={taskCreator}/>
                </>
                )}
            />}
            {
                isModalOpen && 
                <AttachmentCarousel 
                    closeCallback={() => setIsModalOpen(false)}
                    attachments={attachments} 
                    currentIndex={currIdx} />
            }

        </>
    )
});

export default InnerHTMLDescription;

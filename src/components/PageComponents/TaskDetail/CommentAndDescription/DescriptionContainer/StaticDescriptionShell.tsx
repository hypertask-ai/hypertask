"use client";

import { useEffect, useMemo, useRef, type CSSProperties, type MouseEvent } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import styles from "@/styles/tiptap.module.scss";
import dragStyles from "@/styles/FileDragAndDrop.module.scss";
import { taskDetailSpacing } from "@/lib/configs/taskDetail.config";
import {
  isInternalTaskDetailHref,
  preserveInboxFlowOnTaskHref,
  shouldFollowLinkNatively,
} from "@/lib/taskDetailInboxFlow";
import { cn } from "@/utils/undoActions/helperFuncs";
import EmptyDescriptionHint from "@/components/RTE/Components/EmptyDescriptionHint";
import { isEmptyEditorHtml, toEditorHtml } from "./staticDescriptionHtml";
import { sanitizeDescriptionHtml } from "@/utils/helperFunctions/sanitizeHtml";
import { replaceFigmaEmbedsWithPlaceholders } from "@/lib/figma/figmaCard";
import { hydrateFigmaCards } from "@/components/RTE/Extensions/FigmaTiptap/figmaCardElement";
import { useFlag } from "@/hooks/useFlag";
import { HTPR_10181_FIGMA_CARDS_OPEN_FLAG } from "@/lib/flags/definitions/htpr-10181-figma-cards-open";

const editorRootClassName = "tiptap ProseMirror";
const descriptionEditClassName = "description-edit-container";

const PROSEMIRROR_ROOT_STYLE: CSSProperties = {
  position: "relative",
  wordWrap: "break-word",
  whiteSpace: "normal",
  fontVariantLigatures: "none",
  fontFeatureSettings: '"liga" 0',
};

export type DescriptionIntentProps = {
  onPointerDownCapture: () => void;
  onFocusCapture: () => void;
  onKeyDownCapture: () => void;
};

export function StaticDescriptionBody({ html, isMbl }: { html: string; isMbl: boolean }) {
  const contentRootRef = useRef<HTMLDivElement>(null);
  const figmaCardsOpen = useFlag(HTPR_10181_FIGMA_CARDS_OPEN_FLAG);
  const editorHtml = useMemo(() => toEditorHtml(html), [html]);
  const content = sanitizeDescriptionHtml(
    figmaCardsOpen
      ? replaceFigmaEmbedsWithPlaceholders(editorHtml, { standaloneLinks: true })
      : editorHtml,
  );
  useEffect(() => {
    const root = contentRootRef.current;
    if (!root || !content.includes("data-figma-card-url")) return;
    return figmaCardsOpen
      ? hydrateFigmaCards(root, { openFileLinks: true })
      : undefined;
  }, [content, figmaCardsOpen, isMbl]);
  const text = (
    <>
      {isEmptyEditorHtml(editorHtml) && <EmptyDescriptionHint isMbl={isMbl} />}
      <div className="">
        <div
          ref={contentRootRef}
          contentEditable={false}
          translate="no"
          className={editorRootClassName}
          style={PROSEMIRROR_ROOT_STYLE}
          dangerouslySetInnerHTML={{ __html: content }}
        />
      </div>
    </>
  );

  if (isMbl) {
    return (
      <div
        id="description"
        tabIndex={0}
        style={{ borderLeftWidth: 0 }}
        className={`w-full min-h-[64px] scrollbar-none bg-comment-description ${descriptionEditClassName} ${styles.hellow} outline-none flex-wrap border-transparent py-1 border-0 w-full items-center bg-transparent px-0`}
      >
        <div
          id="description-input"
          tabIndex={-1}
          className={`w-full min-w-0 relative col-[1_/_3] min-h-[78px] scrollbar-none @sm:max-h-full max-w-[85cqw] @sm:max-w-[560px] @md:max-w-full break-normal ${styles.editorContainer} ${styles.readOnlyDescription} mt-2 ${styles.unstacked}`}
        >
          {text}
        </div>
      </div>
    );
  }
  return (
    <div
      id="description"
      tabIndex={0}
      style={{ borderLeftWidth: 0 }}
      className={`w-full flex flex-col scrollbar-none items-center bg-comment-description ${descriptionEditClassName} ${styles.hellow} outline-none items-center bg-transparent px-0`}
    >
      <div className={dragStyles.container}>
        <div
          id="description-input"
          tabIndex={-1}
          className={`transition-all w-full duration-[40ms] col-[1_/_3] scrollbar-none @sm:max-h-full max-w-[85cqw] @sm:max-w-[560px] @md:max-w-full break-normal ${styles.editorContainer} ${styles.readOnlyDescription} mt-2 ${styles.unstacked}`}
        >
          {text}
        </div>
      </div>
    </div>
  );
}

export default function StaticDescriptionShell({
  html,
  isMbl,
  intent,
}: {
  html: string;
  isMbl: boolean;
  intent: DescriptionIntentProps;
}) {
  const router = useRouter();
  const inboxFlow = useSearchParams()?.get("inboxFlow");

  const onClickCapture = (event: MouseEvent<HTMLDivElement>) => {
    const target = event.target;
    if (!(target instanceof Element)) return;
    const href = target.closest("a")?.getAttribute("href");
    if (href && isInternalTaskDetailHref(href)) {
      if (shouldFollowLinkNatively(event)) return;
      event.preventDefault();
      router.push(preserveInboxFlowOnTaskHref(href, inboxFlow));
    }
  };

  return <StaticDescriptionFrame html={html} isMbl={isMbl} {...intent} onClickCapture={onClickCapture} />;
}

export function StaticDescriptionFrame({
  html,
  isMbl,
  ...wrapperProps
}: { html: string; isMbl: boolean } & Partial<DescriptionIntentProps> & {
  onClickCapture?: (event: MouseEvent<HTMLDivElement>) => void;
}) {
  return (
    <div
      id="main-wrapper-description"
      {...wrapperProps}
      className={cn(
        "col-start-1 col-end-3 relative text-white-black",
        isMbl ? taskDetailSpacing.mobile.descriptionContainer : "",
      )}
    >
      <div id="popover-wrapper-description" className="w-full absolute z-popup hidden h-0" />
      <StaticDescriptionBody html={html} isMbl={isMbl} />
      <button className="hidden" id="popover-button-description" />
    </div>
  );
}

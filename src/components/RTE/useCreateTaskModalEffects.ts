import { useEffect, useRef } from "react";
import type { IForm } from "@/models/CreateTaskModalModels/model";

export function useOpeningSectionId(formValues: IForm) {
  const openingSectionIdRef = useRef<number | undefined>(
    formValues.status?.sectionId,
  );
  const openingProjectIdRef = useRef<number | undefined>(
    formValues.currentProject?.id,
  );
  useEffect(() => {
    if (openingProjectIdRef.current !== formValues.currentProject?.id) {
      openingProjectIdRef.current = formValues.currentProject?.id;
      openingSectionIdRef.current = formValues.status?.sectionId;
      return;
    }
    if (
      openingSectionIdRef.current === undefined &&
      formValues.status?.sectionId !== undefined
    ) {
      openingSectionIdRef.current = formValues.status.sectionId;
    }
  }, [formValues.currentProject?.id, formValues.status?.sectionId]);
  return openingSectionIdRef;
}

export function usePopoverMinHeight(
  popoverId: string,
  wrapperId: string,
  isOpen: boolean,
) {
  useEffect(() => {
    const popover = document.getElementById(popoverId);
    const targetDiv = document.getElementById(wrapperId);
    const calculatePopoverPosition = (
      targetDiv: HTMLElement,
      popover: HTMLElement
    ) => {
      const popoverHeight = popover.offsetHeight;
      console.log("Size ===> new min height", popoverHeight + 30);
      targetDiv.style.minHeight = `${popoverHeight + 30}px`;
    };

    const resizeObserver = new ResizeObserver(() => {
      console.log("Size ==> is changing");
      if (!popover) return;

      if (targetDiv) {
        calculatePopoverPosition(targetDiv, popover);
      }
    });

    if (popover) resizeObserver.observe(popover);
    else {
      targetDiv!.style.minHeight = "unset";
    }

    return () => {
      resizeObserver.disconnect();
    };
  }, [isOpen]);
}

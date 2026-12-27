import { useEffect, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { prefixUseGetAnnouncements } from "@/hooks/MultiPages/Sidebar/useGetAnnouncements";
import { postJson } from "@/lib/httpClient";
import { getExplicitLevel, type IAnnouncement } from "@/models/Announcements/model";

export function useAnnouncementInterruptions({
  announcementsFromQuery,
  currentUserId,
  interruptionsAllowed,
  pathname,
  setShowAnnouncementSlide,
  showAnnouncementSlide,
  showTrialModal,
}: {
  announcementsFromQuery: unknown;
  currentUserId: number | undefined;
  interruptionsAllowed: boolean;
  pathname: string | null;
  setShowAnnouncementSlide: (announcement: IAnnouncement | undefined) => void;
  showAnnouncementSlide: IAnnouncement | undefined;
  showTrialModal: boolean;
}) {
  const queryClient = useQueryClient();
  const [announcements, setAnnouncements] = useState<IAnnouncement[]>([]);
  const [showAnnouncementBanner, setShowAnnouncementBanner] = useState<
    IAnnouncement | undefined
  >();
  const autoInterruptedIds = useRef<Set<number>>(new Set());

  const markAnnouncementRead = (announcementId: number) => {
    if (!currentUserId) return;
    const readAt = new Date().toISOString();
    queryClient.setQueryData(
      [prefixUseGetAnnouncements, currentUserId],
      (previous: IAnnouncement[] | undefined) =>
        Array.isArray(previous)
          ? previous.map((item) =>
              item.announcementId === announcementId
                ? { ...item, readAt }
                : item,
            )
          : previous,
    );
    void postJson("/api/users/announcements/getUserAnnouncements", {
      userId: currentUserId,
      announcementIds: [announcementId],
    }).catch((error) =>
      console.error("Failed to mark announcement read", error),
    );
  };

  const triggerAnnouncementInterruption = (loadedAnnouncements: unknown) => {
    const announcementList = Array.isArray(loadedAnnouncements)
      ? (loadedAnnouncements as IAnnouncement[])
      : [];
    setAnnouncements(announcementList);

    if (!interruptionsAllowed) return;
    if (showAnnouncementSlide || showAnnouncementBanner || showTrialModal)
      return;

    const next = announcementList.find((announcement) => {
      if (announcement.readAt) return false;
      const level = getExplicitLevel(announcement.announcement.body);
      if (level === "banner") return true;
      return (
        level === "takeover" &&
        (announcement.announcement.body.slides?.length ?? 0) > 0
      );
    });
    if (!next || autoInterruptedIds.current.has(next.announcementId)) return;
    autoInterruptedIds.current.add(next.announcementId);

    if (getExplicitLevel(next.announcement.body) === "takeover") {
      setShowAnnouncementSlide(next);
    } else {
      setShowAnnouncementBanner(next);
    }
  };

  useEffect(() => {
    triggerAnnouncementInterruption(announcementsFromQuery);
  }, [
    announcementsFromQuery,
    pathname,
    showTrialModal,
    showAnnouncementSlide,
    showAnnouncementBanner,
  ]);

  useEffect(() => {
    if (showAnnouncementSlide) setShowAnnouncementBanner(undefined);
  }, [showAnnouncementSlide]);

  return {
    announcements,
    markAnnouncementRead,
    setShowAnnouncementBanner,
    showAnnouncementBanner,
  };
}

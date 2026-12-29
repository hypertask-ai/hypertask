import { useEffect, useRef } from "react";
import type { ProjectId } from "@/lib/ids";
import { isFavoriteBoardShortcut } from "@/lib/constants/shortcuts";
import {
  FIRST_VIEW_REQUEST_TTL_MS,
  readFavoriteBoardTap,
  type FavoriteBoardTap,
} from "@/lib/keyboard/favoriteBoardTap";
import { areGlobalShortcutsEnabled } from "@/lib/keyboard/globalShortcutRoutes";
import { isSidebarChatComposerTarget } from "@/lib/keyboard/sidebarChatTyping";
import { useSetRecoilState } from "@/lib/state";
import type { IFavorites } from "@/models/model";
import { firstViewRequestAtom } from "@/store";

type Options = {
  favorites: IFavorites[];
  isApple: boolean;
  pathname: string | null;
  blocked: boolean;
};

export const useFavoriteBoardDoubleTap = (options: Options) => {
  const setFirstViewRequest = useSetRecoilState(firstViewRequestAtom);
  const optionsRef = useRef(options);
  optionsRef.current = options;
  const previousTap = useRef<FavoriteBoardTap | null>(null);

  useEffect(() => {
    const handleFavoriteBoardTap = (event: KeyboardEvent) => {
      const { favorites, isApple, pathname, blocked } = optionsRef.current;
      if (!isFavoriteBoardShortcut(event, isApple)) return;
      if (blocked || !areGlobalShortcutsEnabled(pathname)) return;
      if (!pathname?.startsWith("/project") && isSidebarChatComposerTarget(event.target)) return;

      const digit = Number(event.code.replace("Digit", ""));
      const favorite = favorites.find((item) => item.index === digit);
      if (!favorite) return;

      const { kind, tap } = readFavoriteBoardTap(previousTap.current, {
        digit,
        at: event.timeStamp,
        repeat: event.repeat,
      });
      previousTap.current = tap;
      if (kind === "single") {
        setFirstViewRequest(null);
        return;
      }

      event.preventDefault();
      event.stopImmediatePropagation();
      if (kind === "double") {
        setFirstViewRequest({
          projectId: favorite.projectId as ProjectId,
          expiresAt: Date.now() + FIRST_VIEW_REQUEST_TTL_MS,
        });
      }
    };
    document.addEventListener("keydown", handleFavoriteBoardTap, true);
    return () => document.removeEventListener("keydown", handleFavoriteBoardTap, true);
  }, [setFirstViewRequest]);
};

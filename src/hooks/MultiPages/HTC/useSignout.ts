import { useQueryClient } from "@tanstack/react-query";
import toast from "react-hot-toast";
import { clearPersistedState, useResetRecoilState } from "@/lib/state";
import useFcmToken from "@/hooks/General/useFcmToken";
import { deleteJson } from "@/lib/httpClient";
import { ALL_UTM_COOKIE_NAMES } from "@/lib/constants/utm";
import { showAIChatInterfaceAtom } from "@/store";
import { signOutAllAccounts } from "@/lib/auth/accounts";
import { notifyError } from "@/lib/errors/userError";

export const useSignout = (
  _appHandler?: any,
  options?: { redirectTo?: string | null },
) => {
  const redirectTo = options?.redirectTo === undefined ? "/login" : options.redirectTo;
  const { fcmToken } = useFcmToken();
  const queryClient = useQueryClient();
  const resetAIChatInterface = useResetRecoilState(showAIChatInterfaceAtom);

  const handleHardReset = async (): Promise<boolean> => {
    if (fcmToken) {
      try {
        await deleteJson(`/api/users/addDevice?fcmToken=${fcmToken}`, { signal: AbortSignal.timeout(2_000) });
      } catch (error) {
        console.warn("[sign-out] push device removal failed", { errorName: error instanceof Error ? error.name : "unknown" });
      }
    }

    const signedOut = await signOutAllAccounts();
    if (!signedOut) {
      notifyError(new Error("Could not sign out. Please try again."), { action: "sign-out", fallback: "Could not sign out. Please try again.", bucket: "user" });
      return false;
    }
    queryClient.clear();

    if (typeof window !== "undefined") {
      let localReadModelsCleared = false;
      let cleanupTimer: ReturnType<typeof setTimeout> | undefined;
      try {
        localReadModelsCleared = await Promise.race([
          import("@/lib/localReadModels/clear").then(({ clearAllLocalReadModels }) => clearAllLocalReadModels()),
          new Promise<boolean>((resolve) => {
            cleanupTimer = setTimeout(() => resolve(false), 1_500);
          }),
        ]);
      } catch (error) {
        console.error("Could not delete local app data during sign out:", error);
      } finally {
        clearTimeout(cleanupTimer);
      }

      if (!localReadModelsCleared) {
        notifyError(new Error("Signing out. Close other Hypertask tabs to finish removing local app data."), { action: "sign-out-local-data", fallback: "Signing out. Close other Hypertask tabs to finish removing local app data.", bucket: "user" });
      }
    }

    try {
      resetAIChatInterface();
    } catch (error) {
      console.error("Could not reset AI chat state during sign out:", error);
    }

    if (typeof window !== "undefined") {
      try {
        clearPersistedState();
        localStorage.clear();
        document.cookie.split(";").forEach((c) => {
          const cookieName = c.split("=")[0].trim();
          if (
            cookieName !== "theme" &&
            !ALL_UTM_COOKIE_NAMES.includes(cookieName)
          ) {
            document.cookie =
              cookieName + "=;expires=" + new Date(0).toUTCString() + ";path=/";
          }
        });
      } catch (error) {
        console.error("Could not clear browser state during sign out:", error);
      }
    }

    try {
      _appHandler?.();
    } catch (error) {
      console.error("Could not reset app state during sign out:", error);
    }

    if (redirectTo !== null && typeof window !== "undefined") {
      window.location.href = redirectTo;
    }

    if (redirectTo !== null) toast("Signed out successfully!");
    return true;
  };

  return { handleHardReset };
};

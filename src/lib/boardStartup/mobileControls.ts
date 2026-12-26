export const MOBILE_BOARD_CONTROLS_RECOVERY_TIMEOUT_MS = 6_000;

export const shouldShowMobileBoardControls = ({
  projectRoute,
  boardUsable,
  recoveryTimedOut,
  drawnByServer = false,
}: {
  projectRoute: boolean;
  boardUsable: boolean;
  recoveryTimedOut: boolean;
  drawnByServer?: boolean;
}): boolean => !projectRoute || drawnByServer || boardUsable || recoveryTimedOut;

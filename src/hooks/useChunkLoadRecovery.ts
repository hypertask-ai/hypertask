"use client";

import { useEffect } from "react";
import { isChunkLoadError } from "@/utils/helperFunctions/isChunkLoadError";
import {
  browserChunkRecovery,
  recoverChunkLoad,
} from "@/utils/helperFunctions/chunkLoadRecovery";

export function useChunkLoadRecovery(error: unknown) {
  useEffect(() => {
    if (isChunkLoadError(error)) void recoverChunkLoad(browserChunkRecovery());
  }, [error]);
}

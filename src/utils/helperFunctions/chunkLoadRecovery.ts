export const CHUNK_RELOAD_STORAGE_KEY = "ht-chunk-reload";
export const CHUNK_RELOAD_PARAM = "__ht_chunk_reload";

const RELOAD_PREFLIGHT_TIMEOUT_MS = 8 * 1000;

export function nextChunkRecoveryAttempt(rawTries: string | null, maxTries = 2) {
  const parsed = Number.parseInt(rawTries ?? "0", 10);
  const tries = Number.isInteger(parsed) && parsed >= 0 ? parsed : 0;
  return tries < maxTries ? tries + 1 : null;
}

export function buildChunkRecoveryUrl(
  href: string,
  attempt: number,
  nonce = Date.now()
) {
  const url = new URL(href);
  url.searchParams.set(CHUNK_RELOAD_PARAM, `${attempt}-${nonce}`);
  return url.toString();
}

export function stripChunkRecoveryParam(href: string) {
  const url = new URL(href);
  if (!url.searchParams.has(CHUNK_RELOAD_PARAM)) return null;
  url.searchParams.delete(CHUNK_RELOAD_PARAM);
  return url.toString();
}

export async function canReachPage(
  url: string,
  timeoutMs = RELOAD_PREFLIGHT_TIMEOUT_MS
) {
  if (typeof navigator !== "undefined" && navigator.onLine === false) {
    return false;
  }
  if (
    typeof navigator === "undefined" ||
    !/\bHypertaskApp\b/.test(navigator.userAgent)
  ) {
    return true;
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(url, {
      cache: "reload",
      credentials: "same-origin",
      signal: controller.signal,
    });
    return response.ok;
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}

export type ChunkRecoveryEnvironment = {
  href: string;
  currentHref: () => string;
  previousAttempt: string | null;
  canReach: (url: string) => Promise<boolean>;
  claimRecovery: (href: string) => boolean;
  releaseRecovery: (href: string) => void;
  recover: (url: string, attempt: number) => void;
};

export async function recoverChunkLoad(
  environment: ChunkRecoveryEnvironment
): Promise<boolean> {
  const attempt = nextChunkRecoveryAttempt(environment.previousAttempt);
  if (attempt === null) return false;
  if (!environment.claimRecovery(environment.href)) return true;
  try {
    const recoveryUrl = buildChunkRecoveryUrl(environment.href, attempt);
    if (await environment.canReach(recoveryUrl)) {
      if (environment.currentHref() === environment.href) {
        environment.recover(recoveryUrl, attempt);
      } else {
        environment.releaseRecovery(environment.href);
      }
      return true;
    }
  } catch (error) {
    console.warn("[chunkLoadRecovery] Could not recover the failed chunk load", error instanceof Error ? error.name : "unknown");
  }
  environment.releaseRecovery(environment.href);
  return false;
}

export function readChunkRecoveryAttempt(
  getStorage: () => Pick<Storage, "getItem">
): string | null {
  try {
    return getStorage().getItem(CHUNK_RELOAD_STORAGE_KEY);
  } catch {
    return null;
  }
}

const recoveriesInFlight = new Set<string>();

export function browserChunkRecovery(): ChunkRecoveryEnvironment {
  return {
    href: window.location.href,
    currentHref: () => window.location.href,
    previousAttempt: readChunkRecoveryAttempt(() => window.sessionStorage),
    canReach: canReachPage,
    claimRecovery: (href) => {
      if (recoveriesInFlight.has(href)) return false;
      recoveriesInFlight.add(href);
      return true;
    },
    releaseRecovery: (href) => {
      recoveriesInFlight.delete(href);
    },
    recover: (url, attempt) => {
      window.sessionStorage.setItem(CHUNK_RELOAD_STORAGE_KEY, String(attempt));
      window.location.replace(url);
    },
  };
}

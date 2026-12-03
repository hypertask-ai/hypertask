import { MAX_BATCH_CHANNELS } from "./shared";

export type ChannelAuthorization = { auth: string; channel_data?: string };
export type ChannelAuthorizationFailure = { error: string; status: number };
export type ChannelAuthorizationResult = ChannelAuthorization | ChannelAuthorizationFailure;
export type AuthorizeCallback = (error: Error | null, data?: ChannelAuthorization | null) => void;

export const CHANNEL_AUTH_BATCH_WINDOW_MS = 15;
const UNSUPPORTED_STORAGE_KEY = "hypertask:realtime-batch-auth-unsupported";

export class ChannelAuthorizationError extends Error {
  constructor(message: string, readonly status: number) {
    super(message);
    this.name = "ChannelAuthorizationError";
  }
}

type Results = Record<string, ChannelAuthorizationResult>;
type Batch = { names: string[]; callbacks: Map<string, AuthorizeCallback>; timer: ReturnType<typeof setTimeout> };
type Send = (socketId: string, names: string[]) => Promise<Results | null>;
type Timers = { setTimer?: typeof setTimeout; clearTimer?: typeof clearTimeout };
type QueueOptions = Timers & { send: Send; windowMs?: number; maxChannels?: number };

const failed = (message = "Unable to authorize realtime channel", status = 0) => new ChannelAuthorizationError(message, status);

export function createChannelAuthorizationQueue({
  send, windowMs = CHANNEL_AUTH_BATCH_WINDOW_MS, maxChannels = MAX_BATCH_CHANNELS,
  setTimer = setTimeout, clearTimer = clearTimeout,
}: QueueOptions) {
  const batches = new Map<string, Batch>();

  const settle = (batch: Batch, results: Results | null, failure?: Error) => {
    for (const name of batch.names) {
      const callback = batch.callbacks.get(name);
      const result = results?.[name];
      if (!callback) continue;
      if (failure) callback(failure, null);
      else if (result && "auth" in result) callback(null, result);
      else if (result) callback(failed(result.error, result.status), null);
      else callback(failed(), null);
    }
  };

  const flush = (socketId: string) => {
    const batch = batches.get(socketId);
    if (!batch) return;
    batches.delete(socketId);
    clearTimer(batch.timer);
    Promise.resolve(send(socketId, batch.names)).then(
      (results) => settle(batch, results),
      (error: unknown) => settle(batch, null, error instanceof Error ? error : failed()),
    );
  };

  return {
    authorize(socketId: string, channelName: string, callback: AuthorizeCallback) {
      let batch = batches.get(socketId);
      if (batch && batch.names.length >= maxChannels) {
        flush(socketId);
        batch = undefined;
      }
      if (!batch) {
        batch = { names: [], callbacks: new Map(), timer: setTimer(() => flush(socketId), windowMs) };
        batches.set(socketId, batch);
      }
      if (!batch.callbacks.has(channelName)) batch.names.push(channelName);
      batch.callbacks.set(channelName, callback);
    },
    flush,
  };
}

type StorageLike = Pick<Storage, "getItem" | "setItem">;
type Request = (input: string, init: RequestInit) => Promise<Response>;
type AuthorizerOptions = Timers & { endpoint?: string; windowMs?: number; request?: Request; storage?: () => StorageLike | null };

function unsupportedFlag(storage: StorageLike | null | undefined, remember = false) {
  try { if (remember) storage?.setItem(UNSUPPORTED_STORAGE_KEY, "1"); return storage?.getItem(UNSUPPORTED_STORAGE_KEY) === "1"; }
  catch { return false; }
}

const defaultStorage = (): StorageLike | null => {
  try {
    return typeof window === "undefined" ? null : window.sessionStorage;
  } catch {
    return null;
  }
};

async function postJson(request: Request, endpoint: string, payload: unknown) {
  const response = await request(endpoint, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload), credentials: "same-origin" });
  return { response, body: (await response.json().catch(() => null)) as unknown };
}

async function postChannel(request: Request, endpoint: string, socketId: string, channelName: string): Promise<ChannelAuthorizationResult> {
  const { response, body } = await postJson(request, endpoint, { socket_id: socketId, channel_name: channelName });
  if (response.ok && body && typeof body === "object" && "auth" in body) return body as ChannelAuthorization;
  const error = (body as { error?: string } | null)?.error;
  return { error: error ?? "Unable to authorize realtime channel", status: response.status };
}

export function createPusherChannelAuthorizer(options: AuthorizerOptions = {}) {
  const endpoint = options.endpoint ?? "/api/pusher/auth";
  const request = options.request ?? ((input, init) => fetch(input, init));
  const storage = options.storage ?? defaultStorage;
  let singleRequestsOnly = unsupportedFlag(storage());

  const send: Send = async (socketId, channelNames) => {
    if (!singleRequestsOnly) {
      const { response, body } = await postJson(request, endpoint, { socket_id: socketId, channel_names: channelNames });
      const results = (body as { results?: unknown } | null)?.results;
      if (response.ok && results && typeof results === "object") return results as Results;
      const unsupported = (body as { batchUnsupported?: unknown } | null)?.batchUnsupported === true;
      if (!unsupported) return null;
      singleRequestsOnly = true;
      unsupportedFlag(storage(), true);
    }
    const settled = await Promise.all(
      channelNames.map(async (name) => [name, await postChannel(request, endpoint, socketId, name)] as const),
    );
    return Object.fromEntries(settled);
  };

  const queue = createChannelAuthorizationQueue({
    send,
    windowMs: options.windowMs,
    setTimer: options.setTimer,
    clearTimer: options.clearTimer,
  });

  return (channel: { name: string }) => ({
    authorize(socketId: string, callback: AuthorizeCallback) {
      queue.authorize(socketId, channel.name, callback);
    },
  });
}

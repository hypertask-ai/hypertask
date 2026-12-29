import { MAX_BATCH_CHANNELS } from "./shared";

type Authorization = { auth: string; channel_data?: string; shared_secret?: string };
type Failure = { error: string; status: number };
type Results = Record<string, Authorization | Failure>;
type Callback = (error: Error | null, authData: Authorization | null) => void;
type Batch = { names: string[]; callbacks: Map<string, Callback[]>; timer: ReturnType<typeof setTimeout> };

export const CHANNEL_AUTH_BATCH_WINDOW_MS = 15;
const UNSUPPORTED_KEY = "hypertask:realtime-batch-auth-unsupported";
const FAILED = "Unable to authorize realtime channel";

const authError = (message = FAILED, status = 0) => Object.assign(new Error(message), { status });

function unsupported(remember = false) {
  try {
    const store = typeof window === "undefined" ? null : window.sessionStorage;
    if (!store) return false;
    if (remember) store.setItem(UNSUPPORTED_KEY, "1");
    return store.getItem(UNSUPPORTED_KEY) === "1";
  } catch {
    return false;
  }
}

async function postJson(endpoint: string, payload: unknown) {
  try {
    const response = await fetch(endpoint, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
      credentials: "same-origin",
    });
    const body = (await response.json().catch(() => {
      console.warn("[realtime-batch] Response body was not valid JSON", { status: response.status });
      return null;
    })) as Record<string, unknown> | null;
    return { ok: response.ok, status: response.status, body };
  } catch {
    return { ok: false, status: 0, body: null };
  }
}

export function createPusherChannelAuthorizer(endpoint = "/api/pusher/auth") {
  const batches = new Map<string, Batch>();
  let singleOnly = unsupported();

  const single = async (socketId: string, name: string): Promise<Authorization | Failure> => {
    const { ok, status, body } = await postJson(endpoint, { socket_id: socketId, channel_name: name });
    if (ok && body && "auth" in body) return body as Authorization;
    return { error: (body?.error as string) ?? FAILED, status };
  };

  const send = async (socketId: string, names: string[]): Promise<Results> => {
    if (!singleOnly) {
      const { ok, body } = await postJson(endpoint, { socket_id: socketId, channel_names: names });
      if (ok && body?.results) return body.results as Results;
      if (body?.batchUnsupported === true) {
        singleOnly = true;
        unsupported(true);
      }
    }
    const pairs = await Promise.all(
      names.map(async (name) => [name, await single(socketId, name)] as const),
    );
    return Object.fromEntries(pairs);
  };

  const settle = (batch: Batch, results: Results | null, error?: Error) => {
    for (const name of batch.names) {
      const callbacks = batch.callbacks.get(name);
      const result = results?.[name];
      if (!callbacks) continue;
      for (const callback of callbacks) {
        if (error) callback(error, null);
        else if (result && "auth" in result) callback(null, result);
        else callback(authError(result?.error, result?.status), null);
      }
    }
  };

  const flush = (socketId: string) => {
    const batch = batches.get(socketId);
    if (!batch) return;
    batches.delete(socketId);
    clearTimeout(batch.timer);
    send(socketId, batch.names).then(
      (results) => settle(batch, results),
      (error: unknown) => settle(batch, null, error instanceof Error ? error : authError()),
    );
  };

  const authorize = (socketId: string, name: string, callback: Callback) => {
    let batch = batches.get(socketId);
    if (batch && batch.names.length >= MAX_BATCH_CHANNELS) {
      flush(socketId);
      batch = undefined;
    }
    if (!batch) {
      batch = { names: [], callbacks: new Map(), timer: setTimeout(() => flush(socketId), CHANNEL_AUTH_BATCH_WINDOW_MS) };
      batches.set(socketId, batch);
    }
    const callbacks = batch.callbacks.get(name);
    if (callbacks) callbacks.push(callback);
    else {
      batch.names.push(name);
      batch.callbacks.set(name, [callback]);
    }
  };

  return (channel: { name: string }) => ({
    authorize(socketId: string, callback: Callback) {
      authorize(socketId, channel.name, callback);
    },
  });
}

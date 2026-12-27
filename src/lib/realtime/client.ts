
import { createPusherChannelAuthorizer } from "./batchAuthorizer";

const KEY = process.env.NEXT_PUBLIC_PUSHER_KEY;
const HOST = process.env.NEXT_PUBLIC_PUSHER_HOST;
const PORT = process.env.NEXT_PUBLIC_PUSHER_PORT;
const FORCE_TLS = process.env.NEXT_PUBLIC_PUSHER_USE_TLS === "true";
const CLUSTER = process.env.NEXT_PUBLIC_PUSHER_CLUSTER || "mt1";

type RealtimeClient = import("pusher-js").default;
type RealtimeVisibilityClient = Pick<RealtimeClient, "connect" | "disconnect"> & {
  allChannels: RealtimeClient["allChannels"];
  connection: { state: string };
};
type RealtimeIdleClient = Pick<RealtimeClient, "allChannels" | "disconnect">;
type RealtimeSubscriptionChannel = {
  name: string;
  subscribed?: boolean;
};
type RealtimeSubscriptionClient = Pick<
  RealtimeClient,
  "disconnect" | "unsubscribe"
> & {
  allChannels: () => RealtimeSubscriptionChannel[];
  connection: Pick<RealtimeClient["connection"], "bind" | "unbind">;
};
type RealtimeVisibilityDocument = Pick<
  Document,
  "addEventListener" | "removeEventListener" | "visibilityState"
>;
type RealtimePageTarget = Pick<Window, "addEventListener" | "removeEventListener">;
type RealtimeChannel = ReturnType<RealtimeClient["subscribe"]>;
type RealtimeChannelListener = (...args: never[]) => void;
type RealtimeChannelSubscriber = { events: [string, RealtimeChannelListener][]; channel: RealtimeChannel | null; client: RealtimeClient };

export const REALTIME_HIDDEN_DISCONNECT_DELAY_MS = 30_000;
export const REALTIME_IDLE_DISCONNECT_DELAY_MS = 5_000;
export const REALTIME_SUBSCRIPTION_GRACE_MS = 15_000;
export const REALTIME_DISABLED_STORAGE_KEY = "hypertask:realtime-disabled";
export const REALTIME_LOCAL_OPT_IN_STORAGE_KEY =
  "hypertask:realtime-local-opt-in";
export const MULTIPROMPT_AGENT_MARKER =
  "__multipromptNotificationClickBridgeInstalled";

type RealtimeBrowserContext = {
  __multipromptNotificationClickBridgeInstalled?: boolean;
  location: Pick<Location, "hostname" | "search">;
  navigator: Pick<Navigator, "webdriver">;
  sessionStorage: Pick<Storage, "getItem" | "removeItem" | "setItem">;
} & {
  navigator: Pick<Navigator, "userAgent">;
};

let client: RealtimeClient | null = null;
let clientPromise: Promise<RealtimeClient | null> | null = null;
let removeVisibilityLifecycle: (() => void) | null = null;
let removeIdleDisconnect: (() => void) | null = null;
let removeSubscriptionWatchdog: (() => void) | null = null;
let removeChannelRestore: (() => void) | null = null;
let removeAgentMarkerTrap: (() => void) | null = null;
let connectionGeneration = 0;
const channelSubscribers: Record<string, RealtimeChannelSubscriber[]> = Object.create(null);

function bindSubscriber(name: string, subscriber: RealtimeChannelSubscriber, client: RealtimeClient): void {
  for (const [event, listener] of subscriber.events) subscriber.channel?.unbind(event, listener);
  const registered = client.allChannels().find((candidate) => candidate.name === name);
  const channel = registered && !registered.subscriptionCancelled ? registered : client.subscribe(name);
  subscriber.channel = channel;
  subscriber.client = client;
  for (const [event, listener] of subscriber.events) channel.bind(event, listener);
}

export function restoreRealtimeChannels(client: RealtimeClient | null): void {
  if (!client) return;
  for (const [name, group] of Object.entries(channelSubscribers)) {
    for (const subscriber of group) bindSubscriber(name, subscriber, client);
  }
}

export function retainRealtimeChannel(client: RealtimeClient, name: string) {
  const subscriber: RealtimeChannelSubscriber = { events: [], channel: null, client };
  const group = channelSubscribers[name] ?? (channelSubscribers[name] = []);
  group.push(subscriber);
  bindSubscriber(name, subscriber, client);
  return {
    bind(event: string, listener: RealtimeChannelListener) {
      subscriber.events.push([event, listener]);
      subscriber.channel?.bind(event, listener);
    },
    get subscribed() {
      return subscriber.channel?.subscribed === true;
    },
    release() {
      const idx = group.indexOf(subscriber);
      if (idx === -1) return;
      group.splice(idx, 1);
      for (const [event, listener] of subscriber.events) subscriber.channel?.unbind(event, listener);
      subscriber.channel = null;
      if (group.length > 0) return;
      Reflect.deleteProperty(channelSubscribers, name);
      if (client.allChannels().some((channel) => channel.name === name)) client.unsubscribe(name);
      releaseRealtimeClientIfIdle(client);
    },
  };
}

function loopbackHost(hostname: string): boolean {
  return hostname === "127.0.0.1" || hostname === "localhost";
}

function loopbackPublicBaseUrl(): boolean {
  try {
    return loopbackHost(
      new URL(String(process.env.NEXT_PUBLIC_BASEURL ?? "")).hostname,
    );
  } catch {
    return false;
  }
}

function localStackRealtime(): boolean {
  return (
    process.env.NEXT_PUBLIC_HT_LOCAL_REALTIME === "1" ||
    loopbackPublicBaseUrl()
  );
}

export function localRealtimeOptedIn(hostname: string): boolean {
  return loopbackHost(hostname) && localStackRealtime();
}

function updateRealtimePreference(
  storage: RealtimeBrowserContext["sessionStorage"],
  disabled: boolean,
): void {
  try {
    if (disabled) storage.setItem(REALTIME_DISABLED_STORAGE_KEY, "1");
    else storage.removeItem(REALTIME_DISABLED_STORAGE_KEY);
  } catch (error) {
    console.warn("[realtime/client] Could not save the realtime preference", error instanceof Error ? error.message : String(error));
  }
}

function updateLocalRealtimeOptIn(
  storage: RealtimeBrowserContext["sessionStorage"],
  optedIn: boolean,
): void {
  try {
    if (optedIn) storage.setItem(REALTIME_LOCAL_OPT_IN_STORAGE_KEY, "1");
    else storage.removeItem(REALTIME_LOCAL_OPT_IN_STORAGE_KEY);
  } catch (error) {
    console.warn("[realtime/client] Could not save the local realtime opt-in", error instanceof Error ? error.message : String(error));
  }
}

function localRealtimeOptedInForTab(browser: RealtimeBrowserContext): boolean {
  try {
    return (
      browser.sessionStorage.getItem(REALTIME_LOCAL_OPT_IN_STORAGE_KEY) === "1"
    );
  } catch {
    return false;
  }
}

export function realtimeDisabledForBrowser(
  browser: RealtimeBrowserContext,
): boolean {
  if (browser.__multipromptNotificationClickBridgeInstalled === true) {
    updateRealtimePreference(browser.sessionStorage, true);
    updateLocalRealtimeOptIn(browser.sessionStorage, false);
    return true;
  }

  const localSmokePreference = new URLSearchParams(
    browser.location.search,
  ).get("realtime");
  const localSmokeOrigin = loopbackHost(browser.location.hostname);
  if (localSmokePreference === "off") {
    updateRealtimePreference(browser.sessionStorage, true);
    updateLocalRealtimeOptIn(browser.sessionStorage, false);
    return true;
  }
  if (
    localSmokeOrigin &&
    (localSmokePreference === "on" || localStackRealtime())
  ) {
    updateRealtimePreference(browser.sessionStorage, false);
    updateLocalRealtimeOptIn(browser.sessionStorage, true);
    return false;
  }
  if (localSmokeOrigin && localRealtimeOptedInForTab(browser)) {
    updateRealtimePreference(browser.sessionStorage, false);
    return false;
  }

  if (browser.navigator.webdriver) {
    updateRealtimePreference(browser.sessionStorage, true);
    return true;
  }

  if (/(?:HeadlessChrome|PhantomJS)/i.test(browser.navigator.userAgent)) {
    updateRealtimePreference(browser.sessionStorage, true);
    return true;
  }

  if (localSmokePreference === "on") {
    updateRealtimePreference(browser.sessionStorage, false);
    return false;
  }

  try {
    return (
      browser.sessionStorage.getItem(REALTIME_DISABLED_STORAGE_KEY) === "1"
    );
  } catch {
    return false;
  }
}

export function installRealtimeAgentMarkerTrap(
  browser: RealtimeBrowserContext,
  onAgentDetected: () => void,
): () => void {
  if (browser.__multipromptNotificationClickBridgeInstalled === true) {
    onAgentDetected();
    return () => {};
  }

  const descriptor = Object.getOwnPropertyDescriptor(
    browser,
    MULTIPROMPT_AGENT_MARKER,
  );
  if (descriptor && !descriptor.configurable) return () => {};

  let active = true;
  let value: boolean | undefined =
    browser.__multipromptNotificationClickBridgeInstalled;
  Object.defineProperty(browser, MULTIPROMPT_AGENT_MARKER, {
    configurable: true,
    enumerable: descriptor?.enumerable ?? true,
    get: () => value,
    set: (nextValue: boolean | undefined) => {
      value = nextValue;
      if (!active || nextValue !== true) return;
      active = false;
      Object.defineProperty(browser, MULTIPROMPT_AGENT_MARKER, {
        configurable: true,
        enumerable: descriptor?.enumerable ?? true,
        value: true,
        writable: true,
      });
      onAgentDetected();
    },
  });

  return () => {
    if (!active) return;
    active = false;
    if (descriptor) {
      Object.defineProperty(browser, MULTIPROMPT_AGENT_MARKER, descriptor);
    } else {
      delete browser.__multipromptNotificationClickBridgeInstalled;
    }
  };
}

export function installRealtimeIdleDisconnect(args: {
  client: RealtimeIdleClient;
  disconnectDelayMs?: number;
  clearTimer?: typeof clearTimeout;
  setTimer?: typeof setTimeout;
  shouldDisconnect?: () => boolean;
}): () => void {
  const clearTimer = args.clearTimer ?? clearTimeout;
  const setTimer = args.setTimer ?? setTimeout;
  const timer = setTimer(() => {
    if (
      args.client.allChannels().length === 0 &&
      (args.shouldDisconnect?.() ?? true)
    ) {
      args.client.disconnect();
    }
  }, args.disconnectDelayMs ?? REALTIME_IDLE_DISCONNECT_DELAY_MS);

  return () => clearTimer(timer);
}

export function installRealtimeSubscriptionWatchdog(args: {
  client: RealtimeSubscriptionClient;
  graceMs?: number;
  clearTimer?: typeof clearTimeout;
  setTimer?: typeof setTimeout;
}): () => void {
  const clearTimer = args.clearTimer ?? clearTimeout;
  const setTimer = args.setTimer ?? setTimeout;
  let timer: ReturnType<typeof setTimeout> | null = null;

  const cancelCheck = () => {
    if (timer === null) return;
    clearTimer(timer);
    timer = null;
  };
  const closeConnectionWithoutSubscriptions = () => {
    timer = null;
    const channels = args.client.allChannels();
    if (channels.some((channel) => channel.subscribed === true)) return;

    channels.forEach((channel) => args.client.unsubscribe(channel.name));
    args.client.disconnect();
  };
  const scheduleCheck = () => {
    cancelCheck();
    timer = setTimer(
      closeConnectionWithoutSubscriptions,
      args.graceMs ?? REALTIME_SUBSCRIPTION_GRACE_MS,
    );
  };
  const onConnected = () => scheduleCheck();
  const onDisconnected = () => cancelCheck();

  args.client.connection.bind("connected", onConnected);
  args.client.connection.bind("disconnected", onDisconnected);

  return () => {
    cancelCheck();
    args.client.connection.unbind("connected", onConnected);
    args.client.connection.unbind("disconnected", onDisconnected);
  };
}

function installRealtimeChannelRestore(client: RealtimeClient): () => void {
  const onConnected = () => restoreRealtimeChannels(client);
  client.connection.bind("connected", onConnected);
  return () => client.connection.unbind("connected", onConnected);
}

function cancelRealtimeIdleDisconnect(): void {
  removeIdleDisconnect?.();
  removeIdleDisconnect = null;
}

function ensureRealtimeAgentMarkerTrap(browser: RealtimeBrowserContext): void {
  if (removeAgentMarkerTrap) return;
  removeAgentMarkerTrap = installRealtimeAgentMarkerTrap(browser, () => {
    updateRealtimePreference(browser.sessionStorage, true);
    void connectRealtimeClient();
  });
}

export function releaseRealtimeClientIfIdle(
  activeClient: RealtimeClient,
): void {
  if (client !== activeClient) return;
  cancelRealtimeIdleDisconnect();
  removeIdleDisconnect = installRealtimeIdleDisconnect({
    client: activeClient,
    shouldDisconnect: () => client === activeClient,
  });
}

export function realtimeConnectionAttemptAllowed(
  browser: RealtimeBrowserContext,
  attemptGeneration: number,
  currentGeneration: number,
): boolean {
  return (
    attemptGeneration === currentGeneration &&
    !realtimeDisabledForBrowser(browser)
  );
}

export function waitForVisibleDocument(
  documentTarget: RealtimeVisibilityDocument,
): Promise<void> {
  if (documentTarget.visibilityState !== "hidden") return Promise.resolve();

  return new Promise((resolve) => {
    const onVisibilityChange = () => {
      if (documentTarget.visibilityState === "hidden") return;
      documentTarget.removeEventListener("visibilitychange", onVisibilityChange);
      resolve();
    };
    documentTarget.addEventListener("visibilitychange", onVisibilityChange);
  });
}

export function installRealtimeVisibilityLifecycle(args: {
  client: RealtimeVisibilityClient;
  documentTarget: RealtimeVisibilityDocument;
  pageTarget: RealtimePageTarget;
  disconnectDelayMs?: number;
  clearTimer?: typeof clearTimeout;
  setTimer?: typeof setTimeout;
  restoreChannels?: () => boolean;
}): () => void {
  const disconnectDelayMs =
    args.disconnectDelayMs ?? REALTIME_HIDDEN_DISCONNECT_DELAY_MS;
  const clearTimer = args.clearTimer ?? clearTimeout;
  const setTimer = args.setTimer ?? setTimeout;
  let hiddenTimer: ReturnType<typeof setTimeout> | null = null;

  const cancelHiddenDisconnect = () => {
    if (hiddenTimer === null) return;
    clearTimer(hiddenTimer);
    hiddenTimer = null;
  };
  const connectIfNeeded = () => {
    cancelHiddenDisconnect();
    const hasChannels = args.restoreChannels
      ? args.restoreChannels()
      : args.client.allChannels().length > 0;
    if (!hasChannels) return;
    if (args.client.connection.state === "disconnected") {
      args.client.connect();
    }
  };
  const scheduleHiddenDisconnect = () => {
    if (hiddenTimer !== null) return;
    hiddenTimer = setTimer(() => {
      hiddenTimer = null;
      if (args.documentTarget.visibilityState === "hidden") {
        args.client.disconnect();
      }
    }, disconnectDelayMs);
  };
  const syncVisibility = () => {
    if (args.documentTarget.visibilityState === "hidden") {
      scheduleHiddenDisconnect();
    } else {
      connectIfNeeded();
    }
  };
  const onPageHide = () => {
    cancelHiddenDisconnect();
    args.client.disconnect();
  };

  args.documentTarget.addEventListener("visibilitychange", syncVisibility);
  args.pageTarget.addEventListener("pagehide", onPageHide);
  args.pageTarget.addEventListener("pageshow", syncVisibility);
  args.pageTarget.addEventListener("online", connectIfNeeded);
  syncVisibility();

  return () => {
    cancelHiddenDisconnect();
    args.documentTarget.removeEventListener("visibilitychange", syncVisibility);
    args.pageTarget.removeEventListener("pagehide", onPageHide);
    args.pageTarget.removeEventListener("pageshow", syncVisibility);
    args.pageTarget.removeEventListener("online", connectIfNeeded);
  };
}

export function getRealtimeClient(): RealtimeClient | null {
  return client;
}

export async function connectRealtimeClient(): Promise<RealtimeClient | null> {
  if (typeof window === "undefined") return null;
  if (realtimeDisabledForBrowser(window)) {
    connectionGeneration += 1;
    clientPromise = null;
    cancelRealtimeIdleDisconnect();
    removeSubscriptionWatchdog?.();
    removeSubscriptionWatchdog = null;
    removeChannelRestore?.();
    removeChannelRestore = null;
    removeAgentMarkerTrap?.();
    removeAgentMarkerTrap = null;
    removeVisibilityLifecycle?.();
    removeVisibilityLifecycle = null;
    client?.disconnect();
    client = null;
    return null;
  }
  if (!KEY) return null;
  ensureRealtimeAgentMarkerTrap(window);
  cancelRealtimeIdleDisconnect();
  if (client) {
    if (document.visibilityState !== "hidden") {
      restoreRealtimeChannels(client);
      if (client.connection.state === "disconnected") client.connect();
    }
    return client;
  }
  if (!clientPromise) {
    const attemptGeneration = connectionGeneration;
    clientPromise = waitForVisibleDocument(document)
      .then(() => import("pusher-js"))
      .then((mod) => {
        if (
          !realtimeConnectionAttemptAllowed(
            window,
            attemptGeneration,
            connectionGeneration,
          )
        ) {
          if (attemptGeneration === connectionGeneration) clientPromise = null;
          return null;
        }
        const Pusher = mod.default;
        const realtimeClient = new Pusher(KEY, {
          cluster: CLUSTER,
          forceTLS: FORCE_TLS,
          authEndpoint: "/api/pusher/auth",
          authorizer: createPusherChannelAuthorizer(),
          ...(HOST
            ? {
                wsHost: HOST,
                wsPort: PORT ? Number(PORT) : 6001,
                wssPort: PORT ? Number(PORT) : 6001,
                enabledTransports: ["ws", "wss"],
                disableStats: true,
              }
            : {}),
        });
        client = realtimeClient;
        removeVisibilityLifecycle?.();
        removeVisibilityLifecycle = installRealtimeVisibilityLifecycle({
          client: realtimeClient,
          documentTarget: document,
          pageTarget: window,
          restoreChannels: () => {
            restoreRealtimeChannels(realtimeClient);
            return Object.keys(channelSubscribers).length > 0;
          },
        });
        removeSubscriptionWatchdog?.();
        removeSubscriptionWatchdog = installRealtimeSubscriptionWatchdog({
          client: realtimeClient,
        });
        removeChannelRestore?.();
        removeChannelRestore = installRealtimeChannelRestore(realtimeClient);
        releaseRealtimeClientIfIdle(realtimeClient);
        return realtimeClient;
      })
      .catch((error: unknown) => {
        console.warn("[realtime/client] Could not start the realtime client", error instanceof Error ? error.message : String(error));
        if (attemptGeneration === connectionGeneration) clientPromise = null;
        return null;
      });
  }
  return clientPromise;
}

export function getRealtimeSocketId(): string | undefined {
  return client?.connection?.socket_id || undefined;
}

export function realtimeEchoHeaders(): Record<string, string> {
  const socketId = getRealtimeSocketId();
  return socketId ? { "X-Socket-Id": socketId } : {};
}

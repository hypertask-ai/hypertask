import { deleteJsonWithResponse, getJsonWithResponse, postJsonWithResponse } from "@/lib/httpClient";

export type HttpRequestConfig = {
  url?: string;
  method?: string;
  params?: Record<string, unknown>;
  data?: unknown;
  headers?: Record<string, string>;
  signal?: AbortSignal;
};

type EnhancedRequestConfig = HttpRequestConfig & { metadata?: { startTime?: number; endTime?: number; duration?: number } };

export type ApiResponse<T = any> = {
  data: T;
  status: number;
  statusText: string;
  headers: Record<string, string>;
  config: EnhancedRequestConfig;
  duration?: number;
};

const pendingRequests = new Map<string, AbortController>();
const requestKey = (config: HttpRequestConfig) => `${config.method || "GET"}-${config.url}-${JSON.stringify(config.params || {})}-${JSON.stringify(config.data || {})}`;

async function request<T>(url: string, method: string, data?: unknown, options: HttpRequestConfig = {}): Promise<ApiResponse<T>> {
  const startTime = Date.now();
  const config = { ...options, url, method: method.toLowerCase(), data };
  const key = requestKey(config);
  const controller = new AbortController();
  pendingRequests.set(key, controller);
  const timeout = setTimeout(() => controller.abort("timeout"), 30000);
  const signal = options.signal ? AbortSignal.any([options.signal, controller.signal]) : controller.signal;
  const base = process.env.NEXT_PUBLIC_API_BASE_URL || "/api";
  let destination = /^([a-z][a-z\d+.-]*:)?\/\//i.test(url) ? url : `${base.replace(/\/$/, "")}/${url.replace(/^\//, "")}`;
  const params = new URLSearchParams();
  for (const [name, value] of Object.entries(options.params ?? {})) {
    if (value == null) continue;
    for (const item of Array.isArray(value) ? value : [value]) params.append(Array.isArray(value) ? `${name}[]` : name, item instanceof Date ? item.toISOString() : String(item));
  }
  if (params.size) destination += `${destination.includes("?") ? "&" : "?"}${params}`;
  const init = { signal, headers: { "Content-Type": "application/json", ...options.headers } };
  try {
    const response = await (method === "GET" ? getJsonWithResponse<T>(destination, init) : method === "DELETE" ? deleteJsonWithResponse<T>(destination, init) : postJsonWithResponse<T>(destination, data, init));
    const endTime = Date.now();
    return { ...response, statusText: response.statusText, headers: Object.fromEntries(response.headers), config: { ...config, metadata: { startTime, endTime, duration: endTime - startTime } }, duration: endTime - startTime };
  } catch (caught) {
    const error = (caught instanceof Error ? caught : new Error(String(caught))) as Error & { response?: { status: number; data?: { code?: string } }; duration?: number };
    error.duration = Date.now() - startTime;
    if (typeof window !== "undefined" && error.response?.status === 401 && error.response.data?.code === "SESSION_REQUIRED" && !window.location.pathname.startsWith("/login")) {
      try { document.cookie = "nookies_user=; Max-Age=0; path=/"; } catch (cookieError) { console.warn("[httpClient] could not clear the session cookie", cookieError instanceof Error ? cookieError.message : String(cookieError)); }
      window.location.assign("/login");
    }
    if (signal.aborted) throw Object.assign(new Error(controller.signal.reason === "timeout" ? "timeout of 30000ms exceeded" : "canceled"), { name: controller.signal.reason === "timeout" ? "AxiosError" : "CanceledError", isAxiosError: true, code: controller.signal.reason === "timeout" ? "ECONNABORTED" : "ERR_CANCELED", __CANCEL__: controller.signal.reason !== "timeout", config, duration: error.duration });
    if (!error.response) error.message = "Network Error";
    throw Object.assign(error, { name: "AxiosError", isAxiosError: true, code: error.response ? (error.response.status >= 500 ? "ERR_BAD_RESPONSE" : "ERR_BAD_REQUEST") : "ERR_NETWORK", status: error.response?.status, config });
  } finally {
    clearTimeout(timeout);
    pendingRequests.delete(key);
  }
}

export const httpClient = {
  get: <T = any>(url: string, config?: HttpRequestConfig) => request<T>(url, "GET", undefined, config),
  post: <T = any, D = any>(url: string, data?: D, config?: HttpRequestConfig) => request<T>(url, "POST", data, config),
  delete: <T = any>(url: string, config?: HttpRequestConfig) => request<T>(url, "DELETE", undefined, config),
  cancelRequest: (config: HttpRequestConfig): boolean => {
    const key = requestKey(config);
    const controller = pendingRequests.get(key);
    if (!controller) return false;
    controller.abort();
    pendingRequests.delete(key);
    return true;
  },
  cancelRequestsMatching: (pattern: RegExp): number => {
    let count = 0;
    for (const [key, controller] of pendingRequests) {
      if (!pattern.test(key)) continue;
      controller.abort();
      pendingRequests.delete(key);
      count++;
    }
    return count;
  },
};
export const isCancel = (error: unknown): boolean => !!(error && typeof error === "object" && "__CANCEL__" in error && error.__CANCEL__);

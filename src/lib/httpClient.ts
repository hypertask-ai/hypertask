type JsonOptions = Omit<RequestInit, "method" | "body">;

export type JsonResponse<T> = { data: T; status: number; headers: Headers };

async function requestJson<T>(url: string, method: string, body: unknown, options: JsonOptions = {}): Promise<JsonResponse<T>> {
  const headers = new Headers(options.headers);
  if (body !== undefined) headers.set("Content-Type", "application/json");
  const response = await fetch(url, {
    ...options,
    method,
    credentials: "same-origin",
    headers,
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  const text = await response.text();
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    data = text;
  }
  if (!response.ok) {
    throw Object.assign(new Error(`Request failed with status code ${response.status}`), {
      response: { status: response.status, data },
    });
  }
  return { data: data as T, status: response.status, headers: response.headers };
}

const readData = async <T>(request: Promise<JsonResponse<T>>): Promise<T> => (await request).data;

export const getJson = <T = any>(url: string, options?: JsonOptions): Promise<T> =>
  readData(requestJson<T>(url, "GET", undefined, options));

export const postJson = <T = any>(url: string, body?: unknown, options?: JsonOptions): Promise<T> =>
  readData(requestJson<T>(url, "POST", body, options));

export const postJsonWithResponse = <T = any>(url: string, body?: unknown, options?: JsonOptions): Promise<JsonResponse<T>> =>
  requestJson<T>(url, "POST", body, options);

export const putJson = <T = any>(url: string, body?: unknown, options?: JsonOptions): Promise<T> =>
  readData(requestJson<T>(url, "PUT", body, options));

export const patchJson = <T = any>(url: string, body?: unknown, options?: JsonOptions): Promise<T> =>
  readData(requestJson<T>(url, "PATCH", body, options));

export const deleteJson = <T = any>(url: string, options?: JsonOptions): Promise<T> =>
  readData(requestJson<T>(url, "DELETE", undefined, options));

export const deleteJsonWithResponse = <T = any>(url: string, options?: JsonOptions): Promise<JsonResponse<T>> =>
  requestJson<T>(url, "DELETE", undefined, options);

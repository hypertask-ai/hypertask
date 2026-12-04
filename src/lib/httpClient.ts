type JsonOptions = Omit<RequestInit, "method" | "body">;

async function requestJson<T>(url: string, method: string, body: unknown, options: JsonOptions = {}): Promise<T> {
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
  return data as T;
}

export const getJson = <T = any>(url: string, options?: JsonOptions): Promise<T> =>
  requestJson<T>(url, "GET", undefined, options);

export const postJson = <T = any>(url: string, body?: unknown, options?: JsonOptions): Promise<T> =>
  requestJson<T>(url, "POST", body, options);

export const patchJson = <T = any>(url: string, body?: unknown, options?: JsonOptions): Promise<T> =>
  requestJson<T>(url, "PATCH", body, options);

export const deleteJson = <T = any>(url: string, options?: JsonOptions): Promise<T> =>
  requestJson<T>(url, "DELETE", undefined, options);

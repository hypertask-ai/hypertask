type JsonOptions = Omit<RequestInit, "method" | "body">;

export type JsonResponse<T> = { data: T; status: number; statusText: string; headers: Headers };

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
  return { data: data as T, status: response.status, statusText: response.statusText, headers: response.headers };
}

const readData = async <T>(request: Promise<JsonResponse<T>>): Promise<T> => (await request).data;

export const getJson = <T = any>(url: string, options?: JsonOptions): Promise<T> =>
  readData(requestJson<T>(url, "GET", undefined, options));

export const getJsonWithResponse = <T = any>(url: string, options?: JsonOptions): Promise<JsonResponse<T>> =>
  requestJson<T>(url, "GET", undefined, options);

export const postFormDataWithResponse = <T = any>(url: string, body: FormData, options: { headers?: Record<string, string>; onUploadProgress?: (event: ProgressEvent) => void } = {}): Promise<{ data: T }> =>
  new Promise((resolve, reject) => {
    const request = new XMLHttpRequest();
    request.open("POST", url, true);
    for (const [name, value] of Object.entries(options.headers ?? {})) request.setRequestHeader(name, value);
    if (options.onUploadProgress) request.upload.onprogress = options.onUploadProgress;
    request.onload = () => {
      let data;
      try { data = JSON.parse(request.responseText); } catch { data = request.responseText; }
      if (request.status >= 200 && request.status < 300) resolve({ data });
      else reject(Object.assign(new Error(`Request failed with status code ${request.status}`), { response: { status: request.status, data } }));
    };
    request.onerror = () => reject(new Error("Network Error"));
    request.onabort = () => reject(new Error("Request aborted"));
    request.send(body);
  });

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

export const putJsonWithResponse = <T = any>(url: string, body?: unknown, options?: JsonOptions): Promise<JsonResponse<T>> =>
  requestJson<T>(url, "PUT", body, options);

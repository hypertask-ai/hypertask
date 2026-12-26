type ClientCookieOptions = {
  path?: string;
  maxAge?: number;
  expires?: Date;
  sameSite?: boolean | "lax" | "strict" | "none";
  secure?: boolean;
};

export function parseClientCookies(): Record<string, string> {
  const cookies: Record<string, string> = {};
  if (typeof document === "undefined") return cookies;
  for (const pair of document.cookie.split(/; */)) {
    const index = pair.indexOf("=");
    if (index < 0) continue;
    const name = pair.slice(0, index).trim();
    if (cookies[name] !== undefined) continue;
    let value = pair.slice(index + 1).trim();
    if (value[0] === '"') value = value.slice(1, -1);
    try {
      value = decodeURIComponent(value);
    } catch (error) {
      console.warn(
        "[client-cookies] cookie value could not be decoded, using it as stored",
        error instanceof Error ? error.message : String(error),
      );
    }
    cookies[name] = value;
  }
  return cookies;
}

export function setClientCookie(name: string, value: string, options: ClientCookieOptions = {}) {
  if (typeof document === "undefined") return;
  const valid = /^[\u0009\u0020-\u007e\u0080-\u00ff]+$/;
  if (!valid.test(name)) throw new TypeError("Invalid cookie name");
  let cookie = `${name}=${encodeURIComponent(value)}`;
  if (options.maxAge != null) {
    if (!Number.isFinite(options.maxAge)) throw new TypeError("Invalid cookie maxAge");
    cookie += `; Max-Age=${Math.floor(options.maxAge)}`;
  }
  if (options.path) {
    if (!valid.test(options.path)) throw new TypeError("Invalid cookie path");
    cookie += `; Path=${options.path}`;
  }
  if (options.expires) {
    if (!Number.isFinite(options.expires.valueOf())) throw new TypeError("Invalid cookie expires");
    cookie += `; Expires=${options.expires.toUTCString()}`;
  }
  if (options.secure) cookie += "; Secure";
  if (options.sameSite) {
    const sameSite = options.sameSite === true ? "strict" : options.sameSite.toLowerCase();
    if (!["lax", "strict", "none"].includes(sameSite)) throw new TypeError("Invalid cookie sameSite");
    cookie += `; SameSite=${sameSite[0].toUpperCase()}${sameSite.slice(1)}`;
  }
  document.cookie = cookie;
}

export function destroyClientCookie(name: string, options: ClientCookieOptions = {}) {
  setClientCookie(name, "", { ...options, maxAge: -1 });
}

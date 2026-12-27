function asPagesHandler(route) {
  return async ({ method, headers = {}, query = {}, body }, res) => {
    const handler = route[method];
    if (typeof handler !== "function") {
      return res.status(405).json({ message: "Method not allowed" });
    }
    const params = new URLSearchParams();
    for (const [key, value] of Object.entries(query)) for (const item of [value].flat()) if (item !== undefined) params.append(key, String(item));
    const bodyless = method === "GET" || method === "HEAD" || body === undefined;
    const response = await handler(new Request(`https://example.invalid/api/route?${params}`, {
      method, headers: { ...headers, "content-type": "application/json" }, body: bodyless ? undefined : JSON.stringify(body),
    }));
    response.headers.forEach((value, name) => {
      if (name !== "content-type" && typeof res.setHeader === "function") res.setHeader(name, value);
    });
    const text = await response.text();
    return res.status(response.status).json(text ? JSON.parse(text) : undefined);
  };
}

module.exports = { asPagesHandler };

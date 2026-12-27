function asPagesHandler(route) {
  return async ({ method, headers = {}, query = {}, body }, res) => {
    const params = new URLSearchParams();
    for (const [key, value] of Object.entries(query)) for (const item of [value].flat()) params.append(key, item);
    const bodyless = method === "GET" || method === "HEAD" || body === undefined;
    const response = await route[method](new Request(`https://example.invalid/api/route?${params}`, {
      method, headers: { ...headers, "content-type": "application/json" }, body: bodyless ? undefined : JSON.stringify(body),
    }));
    const text = await response.text();
    return res.status(response.status).json(text ? JSON.parse(text) : undefined);
  };
}

module.exports = { asPagesHandler };

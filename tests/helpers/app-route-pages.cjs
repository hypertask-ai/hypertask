function pagesHandlerForAppRoute(load, file, mocks) {
  let handler;
  const { taskWriteHandler } = load("src/lib/api/task-writes/route.ts", mocks);
  const route = load(file, { ...mocks, "@/lib/api/task-writes/appRoute": { appTaskWriteHandlers: (...args) => {
    handler = taskWriteHandler(...args);
    return {};
  } } });
  return withNativeGet(handler, route);
}

function withNativeGet(handler, route) {
  if (!route.GET) return handler;
  return async (req, res) => {
    if (req.method !== "GET") return handler(req, res);
    const url = new URL("https://example.invalid/");
    for (const [name, value] of Object.entries(req.query ?? {})) {
      for (const item of [value].flat()) url.searchParams.append(name, item);
    }
    const response = await route.GET(new Request(url, { headers: req.headers }));
    response.headers.forEach((value, name) => {
      if (name !== "content-type") res.setHeader(name, value);
    });
    return res.status(response.status).json(await response.json());
  };
}

function callAppRoute(route) {
  return async (req, res) => {
    const url = new URL("https://example.invalid/");
    for (const [key, value] of Object.entries(req.query ?? {})) {
      for (const item of [value].flat()) if (item !== undefined) url.searchParams.append(key, item);
    }
    const response = await route[req.method](new Request(url, {
      method: req.method,
      headers: { ...req.headers, "content-type": "application/json" },
      body: req.method === "GET" ? undefined : JSON.stringify(req.body),
    }));
    response.headers.forEach((value, name) => {
      if (name !== "content-type") res.setHeader?.(name, value);
    });
    const text = await response.text();
    return res.status(response.status).json(text ? JSON.parse(text) : undefined);
  };
}

module.exports = { pagesHandlerForAppRoute, callAppRoute, withNativeGet };

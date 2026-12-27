function pagesHandlerForAppRoute(load, file, mocks) {
  let handler;
  const { taskWriteHandler } = load("src/lib/api/task-writes/route.ts", mocks);
  load(file, { ...mocks, "@/lib/api/task-writes/appRoute": { appTaskWriteHandlers: (...args) => {
    handler = taskWriteHandler(...args);
    return {};
  } } });
  return handler;
}

function callAppRoute(route) {
  return async (req, res) => {
    const response = await route[req.method](new Request("https://example.invalid/", {
      method: req.method,
      headers: { ...req.headers, "content-type": "application/json" },
      body: req.method === "GET" ? undefined : JSON.stringify(req.body),
    }));
    const text = await response.text();
    return res.status(response.status).json(text ? JSON.parse(text) : undefined);
  };
}

module.exports = { pagesHandlerForAppRoute, callAppRoute };

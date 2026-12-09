const assert = require("node:assert/strict");
const http = require("node:http");
const test = require("node:test");
const { Agent } = require("undici");
const { loadModule } = require("./helpers/loadModule.cjs");

const safeFetch = loadModule("src/lib/mcp/attachments/safeFetch.ts");
const fetchModule = loadModule("src/lib/net/fetchWithoutBrotli.ts");

for (const status of [301, 302, 303, 307, 308, 300, 304]) {
  test(`AI download ${[300, 304].includes(status) ? "refuses" : "follows"} HTTP ${status} with Location`, async (t) => {
    const seen = [];
    const dispatchers = [];
    const guardedUrls = [];
    const server = http.createServer((request, response) => {
      seen.push(request.url);
      if (request.url === "/start") {
        response.writeHead(status, { location: "/landing" });
        return response.end();
      }
      response.writeHead(200, { "content-type": "text/plain" });
      response.end("download fixture");
    });
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    t.after(() => new Promise((resolve) => server.close(resolve)));
    const { downloadUntrustedUrl } = loadModule("src/lib/net/downloadWithoutBrotli.ts", {
      "@/lib/net/fetchWithoutBrotli": fetchModule,
      "@/lib/mcp/attachments/safeFetch": { ...safeFetch, publicAddressDispatcher: async (url, signal) => {
        assert.ok(signal instanceof AbortSignal);
        guardedUrls.push(url.pathname);
        const dispatcher = new Agent();
        dispatchers.push(dispatcher);
        t.after(() => dispatcher.closed ? undefined : dispatcher.close());
        return dispatcher;
      } },
    });
    const url = new URL(`http://127.0.0.1:${server.address().port}/start`);
    if ([300, 304].includes(status)) {
      await assert.rejects(downloadUntrustedUrl(url), new RegExp(`failed with HTTP ${status}`));
      assert.deepEqual(seen, ["/start"]);
    } else {
      const result = await downloadUntrustedUrl(url);
      assert.equal(Buffer.from(result.data).toString(), "download fixture");
      assert.equal(result.mediaType, "text/plain");
      assert.deepEqual(seen, ["/start", "/landing"]);
    }
    assert.deepEqual(guardedUrls, seen);
    assert.ok(dispatchers.length > 0);
    assert.ok(dispatchers.every((dispatcher) => dispatcher.closed));
  });
}

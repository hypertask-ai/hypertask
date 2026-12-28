const test = require("node:test");
const assert = require("node:assert/strict");
const { loader } = require("./htpr-6927-fixtures.cjs");
const { stubFlags } = require("./helpers/flags.cjs");

const originalMcpUrl = process.env.NEXT_PUBLIC_MCP_SERVER_URL;
process.env.NEXT_PUBLIC_MCP_SERVER_URL = "https://mcp.hypertask.ai/mcp";

const { GET } = loader({ "@/lib/flags": stubFlags() })(
  "src/app/.well-known/oauth-protected-resource/route.ts",
);

test.after(() => {
  if (originalMcpUrl === undefined) delete process.env.NEXT_PUBLIC_MCP_SERVER_URL;
  else process.env.NEXT_PUBLIC_MCP_SERVER_URL = originalMcpUrl;
});

test("protected-resource metadata uses allowed request origins and falls back for disallowed hosts", async () => {
  for (const [host, resource] of [
    ["app.hypertask.ai", "https://app.hypertask.ai/mcp"],
    ["mcp.hypertask.ai", "https://mcp.hypertask.ai/mcp"],
    ["unknown.invalid", "https://mcp.hypertask.ai/mcp"],
  ]) {
    const response = await GET(new Request(`https://${host}/.well-known/oauth-protected-resource`));
    const body = await response.json();

    assert.equal(response.status, 200);
    assert.equal(body.resource, resource);
    assert.deepEqual(body.authorization_servers, ["https://app.hypertask.ai"]);
  }
});

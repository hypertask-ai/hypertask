const assert = require("node:assert/strict");
const path = require("node:path");
const test = require("node:test");
const { NextRequest } = require("next/server");
const { createJiti } = require("jiti");

const root = path.resolve(__dirname, "..");
const originalFetch = global.fetch;
let authenticated;
let enabled;
let principalError;
let accessToken;
let tokenError;
let tokenUserIds;
let figmaConnection;
let calls;
let handler;
let configured;

function stub(file, exports) {
  const filename = path.join(root, file);
  require.cache[filename] = { id: filename, filename, loaded: true, exports };
}

stub("src/lib/figma/oauth.ts", {
  getFigmaOAuthConfig: () =>
    configured ? { clientId: "client", clientSecret: "secret" } : null,
});
stub("src/app/api/figma/_lib.ts", {
  getFigmaAuthenticatedUser: async () => {
    if (!authenticated) return { status: "unauthorized" };
    if (principalError) return { status: "error" };
    return enabled
      ? { status: "allowed", userId: 6 }
      : { status: "disabled" };
  },
});
stub("src/lib/figma/connection.ts", {
  getFigmaAccessToken: async (userId) => {
    tokenUserIds.push(userId);
    if (tokenError) throw new Error("token lookup failed");
    return accessToken;
  },
  getFigmaConnection: async () => figmaConnection,
});

const cacheStore = new Map();
const redis = {
  get: async (key) => cacheStore.get(key) ?? null,
  set: async (key, value) => {
    cacheStore.set(key, value);
    return "OK";
  },
  del: async (key) => (cacheStore.delete(key) ? 1 : 0),
};
stub("src/lib/redis.ts", { getRedis: async () => redis });

const jiti = createJiti(__filename, { alias: { "@": path.join(root, "src") } });
const { GET } = jiti(path.join(root, "src/app/api/figma/oembed/route.ts"));

const KEY = "abcdefghijklmnopqrstuv";
const FIGMA = `https://www.figma.com/design/${KEY}/Checkout-flow`;
const COVER = {
  thumbnail_url: "https://s3-alpha.figma.com/cover.jpg",
  title: "Cover",
  width: 800,
  height: 450,
};
const CACHED = "private, max-age=900, stale-while-revalidate=3600";
const NO_STORE = "private, no-store";
const json = (body, status = 200) => Response.json(body, { status });
const request = (url = FIGMA) =>
  new NextRequest(
    `https://app.test/api/figma/oembed?url=${encodeURIComponent(url)}`,
  );

function reset() {
  authenticated = enabled = configured = true;
  principalError = false;
  tokenError = false;
  accessToken = "viewer-token";
  figmaConnection = { figmaUserId: "figma-a", figmaUserName: "Viewer" };
  tokenUserIds = [];
  calls = [];
  cacheStore.clear();
  handler = (url) => {
    if (url.hostname === "www.figma.com") return json(COVER);
    throw new Error(`Unexpected fetch ${url}`);
  };
  global.fetch = async (input, init) => {
    const url = new URL(String(input));
    calls.push({ url, init });
    return handler(url, init);
  };
}

test.beforeEach(reset);
test.after(() => {
  global.fetch = originalFetch;
});

test("requires a signed session", async () => {
  authenticated = false;
  assert.equal((await GET(request())).status, 401);
  assert.equal(calls.length, 0);
});

test("returns a compact card when the server cannot offer a preview", async () => {
  enabled = false;
  const response = await GET(request());
  assert.equal(calls.length, 0);
  assert.deepEqual(await response.json(), {
    title: "Checkout flow",
    previewUnavailable: true,
  });
  assert.equal(response.headers.get("cache-control"), NO_STORE);
  assert.deepEqual(tokenUserIds, []);

  reset();
  principalError = true;
  const degradedResponse = await GET(request());
  assert.equal(degradedResponse.status, 200);
  assert.equal(degradedResponse.headers.get("cache-control"), NO_STORE);
  assert.deepEqual(tokenUserIds, []);

  reset();
  configured = false;
  const unconfigured = await GET(request());
  assert.deepEqual(await unconfigured.json(), {
    title: "Checkout flow",
    previewUnavailable: true,
  });
  assert.equal(calls.length, 0);
});

test("disconnected viewers get a public cover and a connect link", async () => {
  accessToken = null;

  const response = await GET(request());
  const body = await response.json();
  assert.equal(body.canConnectFigma, true);
  assert.equal(body.thumbnailUrl, COVER.thumbnail_url);
  assert.equal(body.title, "Cover");
  assert.equal(body.liveEmbed, undefined);
  assert.equal(response.headers.get("cache-control"), CACHED);
  assert.equal(response.headers.get("vary"), "Cookie");
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url.hostname, "www.figma.com");

  reset();
  accessToken = null;
  handler = () => json({}, 404);
  const unavailable = await GET(request());
  assert.deepEqual(await unavailable.json(), {
    title: "Checkout flow",
    canConnectFigma: true,
    previewUnavailable: true,
  });
});

test("node links fetch a jpg frame and its title in parallel", async () => {
  let releaseFrame;
  let releaseNode;
  handler = (url) => {
    if (url.hostname === "www.figma.com") return json(COVER);
    if (url.pathname.endsWith("/nodes")) {
      return new Promise((resolve) => {
        releaseNode = () =>
          resolve(json({ nodes: { "12:34": { document: { name: "Hero" } } } }));
      });
    }
    return new Promise((resolve) => {
      releaseFrame = () =>
        resolve(json({ images: { "12:34": "https://s3-alpha.figma.com/frame.jpg" } }));
    });
  };

  const responsePromise = GET(request(`${FIGMA}?node-id=12-34`));
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(typeof releaseNode, "function");
  assert.equal(typeof releaseFrame, "function");
  releaseNode();
  releaseFrame();
  const response = await responsePromise;
  const body = await response.json();

  assert.equal(body.previewImages.length, 1);
  assert.deepEqual(body.previewImages[0], {
    url: "https://s3-alpha.figma.com/frame.jpg",
    name: "Hero",
  });
  assert.equal(body.thumbnailUrl, "https://s3-alpha.figma.com/frame.jpg");
  assert.equal(body.title, "Hero");
  assert.equal(body.liveEmbed, undefined);
  assert.equal(response.headers.get("cache-control"), CACHED);

  const imagesCall = calls.find(({ url }) => url.pathname.includes("/images/"));
  assert.equal(imagesCall.url.searchParams.get("ids"), "12:34");
  assert.equal(imagesCall.url.searchParams.get("format"), "jpg");
  assert.equal(imagesCall.url.searchParams.get("scale"), "0.5");
  assert.equal(imagesCall.init.headers.Authorization, "Bearer viewer-token");
  const nodesCall = calls.find(({ url }) => url.pathname.endsWith("/nodes"));
  assert.equal(nodesCall.url.searchParams.get("depth"), "1");
  assert.equal(
    calls.some(({ url }) => /^\/v1\/files\/[^/]+$/.test(url.pathname)),
    false,
    "node links must not download the whole file",
  );
});

test("file links read the tiny depth-1 file summary and cap the frames", async () => {
  const frames = Array.from({ length: 4 }, (_, index) => ({
    id: `${index + 1}:${index + 2}`,
    name: `Frame ${index + 1}`,
    type: "FRAME",
  }));
  handler = (url) => {
    if (url.hostname === "www.figma.com") return json(COVER);
    if (url.searchParams.get("depth") === "1") {
      return json({
        name: "Checkout file",
        thumbnailUrl: "https://s3-alpha.figma.com/meta.jpg",
      });
    }
    if (url.pathname.endsWith("/nodes")) throw new Error("no node lookup");
    if (url.searchParams.get("depth") === "2") {
      return json({
        name: "Checkout file",
        document: { children: [{ children: frames }] },
      });
    }
    const ids = url.searchParams.get("ids").split(",");
    assert.deepEqual(ids, frames.slice(0, 2).map(({ id }) => id));
    assert.equal(url.searchParams.get("format"), "jpg");
    return json({
      images: Object.fromEntries(
        ids.map((id) => [id, `https://s3-alpha.figma.com/${id}.jpg`]),
      ),
    });
  };

  const body = await (await GET(request())).json();
  assert.equal(body.title, "Checkout file");
  assert.deepEqual(
    body.previewImages.map(({ name }) => name),
    ["Frame 1", "Frame 2"],
  );
  assert.equal(
    calls.some(({ url }) => url.pathname.endsWith("/meta")),
    false,
    "the metadata endpoint is not requested",
  );
  const summaryCall = calls.find(
    ({ url }) => url.searchParams.get("depth") === "1",
  );
  assert.ok(summaryCall, "the depth-1 file summary must be read for file links");
  assert.equal(summaryCall.init.headers.Authorization, "Bearer viewer-token");
});

test("reads section frames from modern files", async () => {
  handler = (url) => {
    if (url.hostname === "www.figma.com") return json(COVER);
    if (url.searchParams.get("depth") === "1") return json({});
    if (url.pathname.endsWith("/nodes")) throw new Error("unexpected node lookup");
    if (url.searchParams.get("depth") === "2") {
      return json({
        document: {
          children: [
            {
              children: [
                {
                  id: "10:0",
                  type: "SECTION",
                  name: "Checkout section",
                  children: [{ id: "10:2", type: "FRAME", name: "Inner" }],
                },
              ],
            },
          ],
        },
      });
    }
    const ids = url.searchParams.get("ids").split(",");
    assert.deepEqual(ids, ["10:0"]);
    return json({ images: { "10:0": "https://s3-alpha.figma.com/section.jpg" } });
  };

  const body = await (await GET(request())).json();
  assert.deepEqual(body.previewImages, [
    { url: "https://s3-alpha.figma.com/section.jpg", name: "Checkout section" },
  ]);
});

test("serves repeat views from the redis cache with no upstream call", async () => {
  const first = await GET(request());
  assert.equal(first.headers.get("cache-control"), CACHED);
  const fetchCount = calls.length;
  assert.equal(cacheStore.size, 1);
  calls = [];

  const second = await GET(request());
  assert.equal(calls.length, 0, "cached previews skip Figma entirely");
  assert.deepEqual(await second.json(), await first.json());

  const differentNode = await GET(request(`${FIGMA}?node-id=1-2`));
  assert.equal(differentNode.status, 200);
  assert.ok(calls.length > 0);
  assert.equal(cacheStore.size >= 1, true);
  assert.equal(fetchCount > 0, true);
});

test("partitions cached previews by the connected figma account", async () => {
  const first = await GET(request());
  const firstBody = await first.json();
  assert.equal(cacheStore.size, 1);
  assert.equal(first.headers.get("cache-control"), CACHED);

  figmaConnection = { figmaUserId: "figma-b", figmaUserName: "Other" };
  accessToken = "other-token";
  calls = [];
  const reconnected = await GET(request());
  assert.ok(calls.length > 0, "a reconnected account bypasses the old preview");
  assert.deepEqual(await reconnected.json(), firstBody);
  assert.equal(cacheStore.size, 2);

  accessToken = null;
  calls = [];
  const disconnected = await GET(request());
  const body = await disconnected.json();
  assert.equal(body.canConnectFigma, true);
  assert.equal(body.previewImages, undefined);
  assert.ok(calls.length > 0, "a disconnected viewer never reads a cached preview");
});

test("keeps the cover fallback when Figma denies the frames", async () => {
  handler = (url) => {
    if (url.hostname === "www.figma.com") return json(COVER);
    if (url.pathname.endsWith("/nodes")) return json({}, 403);
    return json({}, 403);
  };

  const response = await GET(request(`${FIGMA}?node-id=12-34`));
  const body = await response.json();
  assert.equal(body.thumbnailUrl, COVER.thumbnail_url);
  assert.equal(body.previewImages.length, 0);
  assert.equal(body.title, "Cover");
});

test("private files collapse to an unavailable preview", async () => {
  handler = () => json({}, 502);
  const response = await GET(request(`${FIGMA}?node-id=12-34`));
  const body = await response.json();
  assert.equal(body.previewUnavailable, true);
  assert.equal(body.thumbnailUrl, "");
  assert.equal(body.title, "Checkout flow");
  assert.equal(response.headers.get("cache-control"), NO_STORE);
});

test("failed token lookups degrade without caching", async () => {
  tokenError = true;
  const response = await GET(request());
  const body = await response.json();
  assert.equal(body.thumbnailUrl, COVER.thumbnail_url);
  assert.equal(response.headers.get("cache-control"), NO_STORE);
  assert.deepEqual(tokenUserIds, [6]);

  const community = await GET(request("https://www.figma.com/community/file/123"));
  assert.equal(community.status, 200);
  assert.equal((await community.json()).thumbnailUrl, COVER.thumbnail_url);

  reset();
  handler = () => json({}, 502);
  const unavailable = await GET(
    request("https://www.figma.com/community/file/123"),
  );
  assert.equal(unavailable.status, 502);
});

test("never returns a live embed flag", async () => {
  accessToken = null;
  const bodies = [
    await (await GET(request())).json(),
    await (await GET(request(`${FIGMA}?node-id=12-34`))).json(),
    await (await GET(request("https://www.figma.com/community/file/123"))).json(),
  ];
  reset();
  bodies.push(await (await GET(request())).json());

  for (const body of bodies) {
    assert.equal(body.liveEmbed, undefined);
  }
});

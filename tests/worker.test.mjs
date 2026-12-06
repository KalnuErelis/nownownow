import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { createTestHarness } from "wrangler";

// Exercise the Astro build in workerd: real ASSETS routing, HTMLRewriter, and SSR locals.
// Override both Redis aliases so the tests can never record a production click.
const server = createTestHarness({ workers: [{
  configPath: "./wrangler.jsonc",
  secrets: { UPSTASH_REDIS_REST_URL: "", KV_REST_API_URL: "", GO_STATS_TOKEN: "worker-test-token" }
}] });
const request = (path, accept, init) => server.fetch(`https://kadunas.com${path}`, {
  redirect: "manual", ...init, headers: { Accept: accept, ...init?.headers }
});

function assertDiscovery(headers) {
  assert.equal(headers.get("content-signal"), "search=yes, ai-input=yes, ai-train=yes");
  assert.ok(headers.get("vary")?.toLowerCase().split(/\s*,\s*/).includes("accept"));
  for (const link of [
    '</sitemap-index.xml>; rel="sitemap"; type="application/xml"',
    '</llms.txt>; rel="describedby"; type="text/plain"',
    '</rss.xml>; rel="alternate"; type="application/rss+xml"'
  ]) assert.ok(headers.get("link")?.includes(link), link);
}

describe("built Cloudflare Worker", () => {
  before(() => server.listen());
  after(() => server.close());

  it("redirects www before route dispatch and preserves the encoded path and query", async () => {
    const response = await server.fetch("http://www.kadunas.com/go/lemlist?from=a%2Fb", { redirect: "manual" });
    assert.equal(response.status, 301);
    assert.equal(response.headers.get("location"), "https://kadunas.com/go/lemlist?from=a%2Fb");
    assert.equal(response.headers.get("content-signal"), null);
  });

  it("decorates static HTML without changing its body", async () => {
    const response = await request("/about/", "text/html");
    assert.equal(response.status, 200);
    assert.match(response.headers.get("content-type"), /^text\/html\b/);
    assertDiscovery(response.headers);
    const html = await response.text();
    assert.match(html, /static\.cloudflareinsights\.com\/beacon\.min\.js/);
    assert.match(html, /googletagmanager\.com\/gtag\/js\?id=G-4KV8MWH4SB/);
  });

  it("negotiates the main content as Markdown with metadata and working links", async () => {
    const response = await request("/about/", "text/html;q=0.4, text/markdown");
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("content-type"), "text/markdown; charset=utf-8");
    assertDiscovery(response.headers);
    assert.equal(response.headers.get("etag"), null);
    const body = await response.text();
    assert.match(body, /^---\ntitle: .*About \| Jaunius Kadunas/m);
    assert.match(body, /^description: .*Background, trajectory, and working style of Jaunius Kadunas\./m);
    assert.match(body, /^# About$/m);
    assert.match(body, /\[GitHub\]\(https:\/\/github\.com\//);
    assert.doesNotMatch(body, /static\.cloudflareinsights\.com|googletagmanager\.com|<script\b/);
    assert.equal(Number(response.headers.get("x-markdown-tokens")), Math.ceil(body.length / 4));
  });

  it("uses specific media ranges over wildcards and defaults to HTML on ties", async () => {
    for (const [accept, type] of [
      ["text/*;q=1, text/html;q=0", "markdown"],
      ["text/markdown;q=0, */*", "html"],
      ["text/markdown;q=0.3, text/html;q=0.7", "html"],
      ["text/markdown, text/html", "html"],
      ["*/*", "html"]
    ]) {
      const response = await request("/about/", accept, { method: "HEAD" });
      assert.match(response.headers.get("content-type"), new RegExp(`^text/${type}\\b`), accept);
    }
  });

  it("returns the selected representation headers but no body on HEAD", async () => {
    for (const accept of ["text/html", "text/markdown"]) {
      const get = await request("/about/", accept);
      const head = await request("/about/", accept, { method: "HEAD" });
      assert.equal(head.status, 200);
      assertDiscovery(head.headers);
      assert.equal(head.headers.get("content-type"), get.headers.get("content-type"));
      assert.equal(head.headers.get("x-markdown-tokens"), get.headers.get("x-markdown-tokens"));
      assert.equal(await head.text(), "");
    }
  });

  it("lets Astro handle /go and /api without public representation headers", async () => {
    const go = await request("/go/lemlist", "text/markdown");
    assert.equal(go.status, 302);
    assert.equal(go.headers.get("location"), "https://get.lemlist.com/jaunius");
    const stats = await request("/api/go-stats", "text/markdown");
    assert.equal(stats.status, 401);
    assert.deepEqual(await stats.json(), { error: "unauthorized" });
    const authenticated = await request("/api/go-stats?days=0", "text/markdown", {
      headers: { Authorization: "Bearer worker-test-token" }
    });
    assert.equal(authenticated.status, 400);
    for (const response of [go, stats, authenticated]) {
      assert.equal(response.headers.get("cache-control"), "private, no-store");
      assert.equal(response.headers.get("x-robots-tag"), "noindex");
      assert.equal(response.headers.get("content-signal"), null);
      assert.equal(response.headers.get("x-markdown-tokens"), null);
      assert.equal(response.headers.get("link"), null);
    }
  });

  it("serves discovery files unchanged and never publishes Worker code as an asset", async () => {
    for (const path of ["/llms.txt", "/robots.txt", "/sitemap-index.xml", "/sitemap.xml", "/rss.xml"]) {
      const response = await request(path, "text/markdown");
      assert.equal(response.status, 200, path);
      assert.equal(response.headers.get("content-signal"), null, path);
    }
    for (const path of ["/_worker.js/index.js", "/_routes.json", "/not-a-real-page/"]) {
      const response = await request(path, "text/markdown");
      assert.equal(response.status, 404, path);
      assert.equal(response.headers.get("content-signal"), null, path);
    }
  });
});

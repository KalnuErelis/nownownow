import { createExports as createAstroExports } from "@astrojs/cloudflare/entrypoints/server.js";
import type { SSRManifest } from "astro";
import { prefersMarkdown } from "./lib/aeo/accept";
import { toMarkdown } from "./lib/aeo/markdown";

const contentSignal = "search=yes, ai-input=yes, ai-train=yes";
const discoveryLinks = [
  '</sitemap-index.xml>; rel="sitemap"; type="application/xml"',
  '</llms.txt>; rel="describedby"; type="text/plain"',
  '</rss.xml>; rel="alternate"; type="application/rss+xml"'
].join(", ");

function isPublicHtml(response: Response): boolean {
  return response.status === 200 && /^text\/html(?:\s*;|$)/i.test(response.headers.get("Content-Type") ?? "");
}

export function createExports(manifest: SSRManifest) {
  const astro = createAstroExports(manifest).default;
  type Args = Parameters<typeof astro.fetch>;
  // Adapter v12 types ASSETS with a browser Request; workerd also accepts its native Request.
  type Bindings = Args[1] & { ASSETS: { fetch(request: Args[0]): Promise<Response> } };
  const fetch = async (request: Args[0], env: Bindings, ctx: Args[2]) => {
    const url = new URL(request.url);
    if (url.hostname === "www.kadunas.com") {
      return Response.redirect(`https://kadunas.com${url.pathname}${url.search}`, 301);
    }
    if (url.pathname.startsWith("/go/") || url.pathname.startsWith("/api/")) {
      return astro.fetch(request, env, ctx);
    }

    let asset = await env.ASSETS.fetch(request);
    const head = request.method === "HEAD";
    if (!head && request.method !== "GET") return asset;
    const markdown = prefersMarkdown(request.headers.get("Accept"));
    // Ranges and validators apply to the source HTML, not its Markdown representation.
    if (markdown && (asset.status === 304 || asset.status === 206 || (head && isPublicHtml(asset)))) {
      const source = await env.ASSETS.fetch(request.url);
      if (!isPublicHtml(source)) return asset;
      asset = source;
    }
    if (!isPublicHtml(asset)) return asset;

    const headers = new Headers(asset.headers);
    const vary = headers.get("Vary")?.toLowerCase().split(",").map((field) => field.trim());
    if (!vary?.includes("accept") && !vary?.includes("*")) headers.append("Vary", "Accept");
    headers.set("Content-Signal", contentSignal);
    headers.append("Link", discoveryLinks);
    if (!markdown) return new Response(head ? null : asset.body, { headers });

    const body = await toMarkdown(asset, url);
    for (const name of ["Content-Length", "Content-Encoding", "ETag", "Last-Modified", "Accept-Ranges"]) {
      headers.delete(name);
    }
    headers.set("Content-Type", "text/markdown; charset=utf-8");
    // Conventional token estimate (four characters per token), not a model-specific tokenizer.
    headers.set("x-markdown-tokens", String(Math.ceil(body.length / 4)));
    return new Response(head ? null : body, { headers });
  };
  return { default: { fetch } };
}

import type { Element as WorkerElement, HTMLRewriter as WorkerHTMLRewriter } from "@cloudflare/workers-types";
import { decodeHTML, decodeHTMLAttribute } from "entities/decode";

// Astro uses web Response types. Only this module needs the Worker parser global.
declare const HTMLRewriter: new () => Pick<WorkerHTMLRewriter, "on"> & { transform(html: Response): Response };

type Child = string | ContentElement;
interface ContentElement {
  tag: string;
  children: Child[];
  destination?: string;
  label?: string;
  language?: string;
  number?: number;
  spaced?: boolean;
}

const noncontent = new Set("script style nav footer form button template noscript iframe dialog".split(" "));
const voidTags = new Set("area base br col embed hr img input link meta param source track wbr".split(" "));
const blocks = new Set("address article aside blockquote caption dd details div dl dt figcaption figure h1 h2 h3 h4 h5 h6 header hr li main ol p pre section summary table ul".split(" "));
const compact = (value: string) => value.replace(/[\t\n\f\r ]+/g, " ");
const escapeText = (value: string) => value.replace(/[\\`*_\[\]<>]/g, "\\$&");

function attribute(element: WorkerElement, name: string): string {
  return decodeHTMLAttribute(element.getAttribute(name) ?? "");
}

function destination(value: string, base: URL): string | undefined {
  if (!value) return;
  try {
    const url = new URL(value, base);
    if (["http:", "https:", "mailto:", "tel:"].includes(url.protocol)) {
      return url.href.replace(/[()|]/g, (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`);
    }
  } catch { /* Invalid hrefs retain their visible label. */ }
}

function rawText(node: Child): string {
  return typeof node === "string" ? node : node.tag === "br" ? "\n" : node.children.map(rawText).join("");
}

function fence(value: string, minimum: number): string {
  let length = minimum;
  for (const match of value.matchAll(/`+/g)) length = Math.max(length, match[0].length + 1);
  return "`".repeat(length);
}

function group(children: Child[], spaced = false): string {
  const paragraphs: string[] = [];
  let inline = "";
  for (const child of children) {
    const text = render(child);
    if (typeof child !== "string" && blocks.has(child.tag)) {
      if (inline.trim()) paragraphs.push(inline.trim());
      if (text.trim()) paragraphs.push(text.trim());
      inline = "";
    } else if (text) {
      if (spaced && inline.trim() && text.trim()) inline = `${inline.trimEnd()} · ${text.trimStart()}`;
      else inline += inline.endsWith(" ") && text.startsWith(" ") ? text.slice(1) : text;
    }
  }
  if (!paragraphs.length) return inline;
  if (inline.trim()) paragraphs.push(inline.trim());
  return paragraphs.join("\n\n");
}

function renderList(node: ContentElement): string {
  const items: string[] = [];
  let index = node.number ?? 1;
  for (const item of node.children) {
    if (typeof item === "string" || item.tag !== "li") continue;
    index = item.number ?? index;
    const marker = node.tag === "ol" ? `${index++}. ` : "- ";
    const content = group(item.children).trim();
    items.push(marker + content.replace(/\n(?=[^\n])/g, "\n" + " ".repeat(marker.length)));
  }
  return items.join("\n");
}

function renderTable(node: ContentElement): string {
  const rows: string[][] = [];
  let caption = "";
  let hasHeader = false;
  function collect(parent: ContentElement) {
    for (const child of parent.children) {
      if (typeof child === "string") continue;
      if (child.tag === "caption") caption = group(child.children).trim();
      else if (["thead", "tbody", "tfoot"].includes(child.tag)) collect(child);
      else if (child.tag === "tr") {
        const cells = child.children.filter((cell): cell is ContentElement => typeof cell !== "string" && (cell.tag === "td" || cell.tag === "th"));
        if (!rows.length) hasHeader = parent.tag === "thead" || cells.every((cell) => cell.tag === "th");
        rows.push(cells.map((cell) => group(cell.children).trim().replace(/\|/g, "\\|").replace(/\n+/g, "<br>")));
      }
    }
  }
  collect(node);
  const width = rows.reduce((max, row) => Math.max(max, row.length), 0);
  if (!width) return caption;
  if (!hasHeader) rows.unshift([]);
  rows.splice(1, 0, Array<string>(width).fill("---"));
  const table = rows.map((row) => {
    while (row.length < width) row.push("");
    return `| ${row.join(" | ")} |`;
  }).join("\n");
  return caption ? `${caption}\n\n${table}` : table;
}

function render(node: Child): string {
  if (typeof node === "string") return escapeText(compact(node));
  switch (node.tag) {
    case "br": return "\\\n";
    case "hr": return "---";
    case "img": return node.destination ? `![${escapeText(node.label ?? "")}](${node.destination})` : escapeText(node.label ?? "");
    case "ol": case "ul": return renderList(node);
    case "table": return renderTable(node);
    case "code": case "kbd": case "pre": {
      const text = rawText(node).replace(/\r\n?/g, "\n");
      if (node.tag === "pre") {
        const code = node.children.find((child): child is ContentElement => typeof child !== "string" && child.tag === "code");
        const ticks = fence(text, 3);
        return `${ticks}${code?.language ?? ""}\n${text}${text.endsWith("\n") ? "" : "\n"}${ticks}`;
      }
      const ticks = fence(text, 1);
      const pad = /^`|`$|^ .* $/s.test(text) && text.trim() ? " " : "";
      return `${ticks}${pad}${text.replace(/\n/g, " ")}${pad}${ticks}`;
    }
  }
  const text = group(node.children, node.spaced);
  const trimmed = text.trim();
  if (/^h[1-6]$/.test(node.tag)) return `${"#".repeat(Number(node.tag[1]))} ${trimmed}`;
  if (node.tag === "blockquote") return trimmed.split("\n").map((line) => line ? `> ${line}` : ">").join("\n");
  if (node.tag === "p") {
    return text.replace(/^( *)(#{1,6}|[-+])(?= |$)/, "$1\\$2")
      .replace(/^( *)(\d{1,9})([.)])(?= )/, "$1$2\\$3")
      .replace(/^( *)(-)(-{2,} *)$/, "$1\\$2$3");
  }
  let inline: string;
  if (node.tag === "a" && node.destination) {
    inline = `[${trimmed || escapeText(node.label || node.destination)}](${node.destination})`;
  } else {
    const delimiter = node.tag === "strong" || node.tag === "b" ? "**" : node.tag === "em" || node.tag === "i" ? "*" : node.tag === "del" || node.tag === "s" ? "~~" : "";
    if (!delimiter || !trimmed) return text;
    inline = `${delimiter}${trimmed}${delimiter}`;
  }
  return `${text.startsWith(" ") ? " " : ""}${inline}${text.endsWith(" ") ? " " : ""}`;
}

/** Extract the main landmark (or standalone articles), never the surrounding page chrome. */
export async function toMarkdown(html: Response, pageUrl: URL): Promise<string> {
  const mains: ContentElement[] = [];
  const articles: ContentElement[] = [];
  let current: ContentElement | undefined;
  let suppressed = false;
  let title = "";
  let description = "";
  let pendingText = "";
  const rewriter = new HTMLRewriter();
  // Foreign elements can be self-closing; ignore their text without tracking end tags.
  for (const tag of ["svg", "math"]) rewriter.on(tag, { text(chunk) { chunk.remove(); } });
  rewriter.on("*", {
    element(element) {
      if (suppressed || element.namespaceURI !== "http://www.w3.org/1999/xhtml") return;
      const tag = element.tagName;
      const classes = element.getAttribute("class") ?? "";
      if (noncontent.has(tag) || element.hasAttribute("hidden") || element.getAttribute("aria-hidden") === "true" ||
          element.getAttribute("role") === "navigation" || /(?:^|\s)tools-breadcrumb(?:\s|$)/.test(classes)) {
        if (!voidTags.has(tag)) {
          suppressed = true;
          element.onEndTag(() => { suppressed = false; });
        }
        return;
      }
      if (tag === "meta" && !current && attribute(element, "name").toLowerCase() === "description") {
        description = attribute(element, "content");
      }
      if (!current && tag !== "main" && tag !== "article" && tag !== "title") return;
      if (voidTags.has(tag) && tag !== "br" && tag !== "hr" && tag !== "img") return;
      const parent = current;
      const node: ContentElement = { tag, children: [] };
      if (tag === "a" || tag === "img") {
        node.destination = destination(attribute(element, tag === "a" ? "href" : "src"), pageUrl);
        node.label = attribute(element, tag === "a" ? "aria-label" : "alt");
      } else if (tag === "ol" || tag === "li") {
        const number = attribute(element, tag === "ol" ? "start" : "value");
        if (/^-?\d+$/.test(number)) node.number = Number(number);
      } else if (tag === "code") node.language = /(?:^|\s)language-([\w+-]+)/.exec(classes)?.[1];
      else if (/\b(?:hero-meta|post-meta)\b/.test(classes)) node.spaced = true;
      if (parent) parent.children.push(node);
      else if (tag === "main") mains.push(node);
      else if (tag === "article") articles.push(node);
      if (!voidTags.has(tag)) {
        current = node;
        element.onEndTag(() => {
          if (tag === "title" && !parent) title = rawText(node);
          current = parent;
        });
      }
    },
    text(chunk) {
      if (!current || suppressed || chunk.removed) return;
      pendingText += chunk.text;
      if (chunk.lastInTextNode) {
        if (pendingText) current.children.push(decodeHTML(pendingText));
        pendingText = "";
      }
    }
  });
  // Drain the rewritten stream to drive its handlers; do not retain a second copy of the HTML.
  await rewriter.transform(html).body?.pipeTo(new WritableStream());
  const body = group(mains.length ? mains : articles).trim();
  const frontmatter = ["---", `title: ${JSON.stringify(compact(title).trim())}`, `description: ${JSON.stringify(compact(description).trim())}`, `url: ${JSON.stringify(pageUrl.href)}`, "---"].join("\n");
  return body ? `${frontmatter}\n\n${body}\n` : `${frontmatter}\n`;
}

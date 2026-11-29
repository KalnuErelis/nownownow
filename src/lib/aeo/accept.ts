// Commas and semicolons inside quoted media-type parameters are data, not separators.
function* fields(value: string, separator: string): Generator<string> {
  let start = 0;
  let quoted = false;
  for (let i = 0; i < value.length; i++) {
    if (quoted && value[i] === "\\") i++;
    else if (value[i] === '"') quoted = !quoted;
    else if (!quoted && value[i] === separator) {
      yield value.slice(start, i).trim();
      start = i + 1;
    }
  }
  if (!quoted) yield value.slice(start).trim();
}

type Preference = { specificity: number; quality: number };

function consider(preference: Preference, specificity: number, quality: number) {
  if (specificity > preference.specificity ||
      (specificity === preference.specificity && quality > preference.quality)) {
    preference.specificity = specificity;
    preference.quality = quality;
  }
}

/** Negotiate our two UTF-8 representations using RFC 9110 §12.5.1. */
export function prefersMarkdown(accept: string | null): boolean {
  if (!accept) return false;
  const markdown = { specificity: -1, quality: 0 };
  const html = { specificity: -1, quality: 0 };

  ranges: for (const range of fields(accept, ",")) {
    const parameters = fields(range, ";");
    const type = parameters.next().value?.toLowerCase();
    const wildcard = type === "text/*" || type === "*/*";
    if (!wildcard && type !== "text/html" && type !== "text/markdown") continue;

    let quality: number | undefined;
    let charset = false;
    for (const parameter of parameters) {
      if (!parameter) continue;
      const equals = parameter.indexOf("=");
      if (equals <= 0) continue ranges;
      const name = parameter.slice(0, equals).toLowerCase();
      const value = parameter.slice(equals + 1);
      if (name === "q" && quality === undefined && /^(?:0(?:\.\d{0,3})?|1(?:\.0{0,3})?)$/.test(value)) {
        quality = Number(value);
      } else if (name === "charset" && !charset &&
          (value.toLowerCase() === "utf-8" || /^"utf-8"$/i.test(value.startsWith('"') ? value.replace(/\\(.)/g, "$1") : ""))) {
        charset = true;
      } else {
        // Malformed range, or a parameter not present on either offered representation.
        continue ranges;
      }
    }

    const specificity = (type === "*/*" ? 0 : wildcard ? 2 : 4) + Number(charset);
    if (wildcard || type === "text/markdown") consider(markdown, specificity, quality ?? 1);
    if (wildcard || type === "text/html") consider(html, specificity, quality ?? 1);
  }
  return markdown.quality > html.quality;
}

import type { ReactNode } from "react";

const namedEntities: Record<string, string> = {
  amp: "&", apos: "'", quot: '"', lt: "<", gt: ">", nbsp: " ",
  ndash: "–", mdash: "—", lsquo: "‘", rsquo: "’", ldquo: "“", rdquo: "”", hellip: "…",
  copy: "©", reg: "®", trade: "™", eacute: "é", Eacute: "É", aacute: "á", Aacute: "Á",
  iacute: "í", Iacute: "Í", oacute: "ó", Oacute: "Ó", uacute: "ú", Uacute: "Ú", ntilde: "ñ", Ntilde: "Ñ",
  uuml: "ü", Uuml: "Ü", auml: "ä", Auml: "Ä", euml: "ë", Euml: "Ë", iuml: "ï", Iuml: "Ï",
  oouml: "ö", Ouml: "Ö", ccedil: "ç", Ccedil: "Ç", iexcl: "¡", iquest: "¿",
};

/** Decodes text entities only; the result is always rendered as React text, never as HTML. */
export function decodeSafeTextEntities(value: string): string {
  return value.replace(/&(#(?:x[\da-f]+|\d+)|[a-z][a-z\d]+);/giu, (entity, name: string) => {
    if (name[0] !== "#") return namedEntities[name] ?? entity;
    const hexadecimal = name[1]?.toLowerCase() === "x";
    const codePoint = Number.parseInt(name.slice(hexadecimal ? 2 : 1), hexadecimal ? 16 : 10);
    if (!Number.isInteger(codePoint) || codePoint <= 0 || codePoint > 0x10ffff || (codePoint >= 0xd800 && codePoint <= 0xdfff)) return entity;
    return codePoint === 0xa0 ? " " : String.fromCodePoint(codePoint);
  });
}

export function renderSafeMarkdown(source: string): ReactNode[] {
  const text = decodeSafeTextEntities(source).replace(/\r\n?/gu, "\n");
  const lines = text.split("\n");
  const blocks: { headingLevel?: number; lines: string[] }[] = [];
  let paragraphBreak = true;
  for (const line of lines) {
    if (!line.trim()) { paragraphBreak = true; continue; }
    const heading = /^ {0,3}(#{1,6})[ \t]+(.*?)[ \t]*#*[ \t]*$/u.exec(line);
    if (heading) {
      blocks.push({ headingLevel: heading[1]!.length, lines: [heading[2]!] });
      paragraphBreak = false;
      continue;
    }
    const previous = blocks.at(-1);
    if (previous && previous.headingLevel === undefined && !paragraphBreak) previous.lines.push(line);
    else blocks.push({ lines: [line] });
    paragraphBreak = false;
  }
  return blocks.map((block, blockIndex) => {
    const content = block.lines.flatMap((line, lineIndex) => [
      ...(lineIndex ? [<br key={`line-${lineIndex}`} />] : []),
      ...renderSafeInlineMarkdown(line, `block-${blockIndex}-line-${lineIndex}`),
    ]);
    const level = block.headingLevel;
    if (level === 1) return <h1 key={`block-${blockIndex}`}>{content}</h1>;
    if (level === 2) return <h2 key={`block-${blockIndex}`}>{content}</h2>;
    if (level === 3) return <h3 key={`block-${blockIndex}`}>{content}</h3>;
    if (level === 4) return <h4 key={`block-${blockIndex}`}>{content}</h4>;
    if (level === 5) return <h5 key={`block-${blockIndex}`}>{content}</h5>;
    if (level === 6) return <h6 key={`block-${blockIndex}`}>{content}</h6>;
    return <p key={`block-${blockIndex}`}>{content}</p>;
  });
}

export function renderSafeInlineMarkdown(source: string, keyPrefix = "inline"): ReactNode[] {
  const line = decodeSafeTextEntities(source);
  const pattern = /(\*\*[^*\n]+?\*\*|__[^_\n]+?__|\*[^*\n]+?\*|_[^_\n]+?_)/gu;
  const result: ReactNode[] = [];
  let previousEnd = 0;
  let index = 0;
  for (const match of line.matchAll(pattern)) {
    const start = match.index!;
    if (start > previousEnd) result.push(line.slice(previousEnd, start));
    const token = match[0];
    const double = token.startsWith("**") || token.startsWith("__");
    const content = token.slice(double ? 2 : 1, double ? -2 : -1);
    result.push(double ? <strong key={`${keyPrefix}-${index}`}>{content}</strong> : <em key={`${keyPrefix}-${index}`}>{content}</em>);
    previousEnd = start + token.length;
    index++;
  }
  if (previousEnd < line.length || result.length === 0) result.push(line.slice(previousEnd));
  return result;
}

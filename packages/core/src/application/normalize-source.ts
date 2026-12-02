import { createHash } from "node:crypto";
import type { SourceFormat } from "../domain/source-document.js";
import { NORMALIZATION_VERSION, NormalizedStructureSchema, type NarrativeBlock, type NormalizedStructure, type SourceLocator } from "../domain/normalized-narrative-source.js";

export type PageSourceLocator = { page: number; startOffset: number; endOffset: number };
export type NormalizeSourceInput = { sourceId: string; format: SourceFormat; text: string; pageLocators?: PageSourceLocator[] };
export type NormalizeSourceResult = { text: string; inputTextSha256: string; normalizedTextSha256: string; structure: NormalizedStructure };

/** Deterministic structural normalization only; it does not infer narrative entities or canon. */
export class NormalizeSource {
  execute(input: NormalizeSourceInput): NormalizeSourceResult {
    const inputTextSha256 = sha256(input.text);
    const text = normalizeText(input.text);
    const normalizedTextSha256 = sha256(text);
    const blocks = buildBlocks(input, text, inputTextSha256);
    const structure = NormalizedStructureSchema.parse({
      structureVersion: 1, sourceId: input.sourceId, normalizationVersion: NORMALIZATION_VERSION,
      inputTextSha256, normalizedTextSha256, offsetUnit: "UTF16_CODE_UNITS", blocks,
    });
    validateBlockSlices(text, structure.blocks);
    return { text, inputTextSha256, normalizedTextSha256, structure };
  }
}

export function sha256(text: string): string { return createHash("sha256").update(text, "utf8").digest("hex"); }

function normalizeText(input: string): string {
  const withoutBom = input.startsWith("\uFEFF") ? input.slice(1) : input;
  const normalized = withoutBom.replace(/\r\n?/g, "\n");
  if (/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/.test(normalized)) throw new Error("Narrative text contains unsupported control characters");
  return normalized;
}

function buildBlocks(input: NormalizeSourceInput, text: string, inputHash: string): NarrativeBlock[] {
  const lineStarts = getLineStarts(text);
  const blocks: NarrativeBlock[] = [];
  const append = (start: number, end: number, kind: NarrativeBlock["kind"], headingLevel?: number, pageStart?: number, pageEnd?: number) => {
    if (end <= start) return;
    const ordinal = blocks.length + 1;
    const locator: SourceLocator = {
      sourceId: input.sourceId, normalizedStart: start, normalizedEnd: end,
      ...(input.format === "TXT" || input.format === "MARKDOWN" ? { lineStart: lineAt(lineStarts, start), lineEnd: lineAt(lineStarts, end - 1) } : {}),
      ...(headingLevel !== undefined ? { headingLevel } : {}),
      ...(pageStart !== undefined ? { pageStart } : {}), ...(pageEnd !== undefined ? { pageEnd } : {}),
    };
    const idHash = sha256(`${input.sourceId}\0${inputHash}\0${NORMALIZATION_VERSION}\0${ordinal}`);
    blocks.push({ blockId: `NB_${idHash.slice(0, 32)}`, sourceId: input.sourceId, ordinal, kind, startOffset: start, endOffset: end, locator });
  };

  if (input.format === "PDF" && input.pageLocators?.length) {
    const pages = [...input.pageLocators].sort((a, b) => a.page - b.page);
    for (const page of pages) {
      const start = sourceCodePointToNormalizedUtf16(input.text, page.startOffset);
      const end = sourceCodePointToNormalizedUtf16(input.text, page.endOffset);
      if (start === undefined || end === undefined || end < start) throw new Error("PDF page offsets are invalid");
      appendPageBlocks(input, text, start, end, page.page, append);
    }
    return blocks;
  }

  const lines = getLines(text);
  let paragraphStart: number | undefined;
  let paragraphEnd = 0;
  const flushParagraph = () => {
    if (paragraphStart !== undefined) append(paragraphStart, paragraphEnd, input.format === "PDF" ? "TEXT_BLOCK" : "PARAGRAPH");
    paragraphStart = undefined;
  };
  for (const line of lines) {
    const content = text.slice(line.start, line.contentEnd);
    if (!content.trim()) { flushParagraph(); continue; }
    const heading = input.format === "MARKDOWN" ? /^( {0,3})(#{1,6})(?:[ \t]+|$)/.exec(content) : null;
    if (heading) {
      flushParagraph();
      append(line.start, line.contentEnd, "HEADING", heading[2]!.length);
      continue;
    }
    if (paragraphStart === undefined) paragraphStart = line.start;
    paragraphEnd = line.contentEnd;
  }
  flushParagraph();
  return blocks;
}

function appendPageBlocks(input: NormalizeSourceInput, text: string, pageStart: number, pageEnd: number, pageNumber: number, append: (...args: [number, number, NarrativeBlock["kind"], number?, number?, number?]) => void): void {
  let segmentStart: number | undefined;
  let segmentEnd = 0;
  for (const line of getLines(text.slice(pageStart, pageEnd))) {
    const start = pageStart + line.start; const end = pageStart + line.contentEnd;
    if (!text.slice(start, end).trim()) {
      if (segmentStart !== undefined) append(segmentStart, segmentEnd, "TEXT_BLOCK", undefined, pageNumber, pageNumber);
      segmentStart = undefined;
    } else { if (segmentStart === undefined) segmentStart = start; segmentEnd = end; }
  }
  if (segmentStart !== undefined) append(segmentStart, segmentEnd, "TEXT_BLOCK", undefined, pageNumber, pageNumber);
  void input;
}

function getLines(text: string): { start: number; contentEnd: number }[] {
  const result: { start: number; contentEnd: number }[] = [];
  let start = 0;
  for (let index = 0; index <= text.length; index++) if (index === text.length || text.charCodeAt(index) === 10) {
    result.push({ start, contentEnd: index }); start = index + 1;
  }
  return result;
}
function getLineStarts(text: string): number[] { return getLines(text).map((line) => line.start); }
function lineAt(starts: number[], offset: number): number {
  let low = 0; let high = starts.length;
  while (low + 1 < high) { const middle = (low + high) >>> 1; if (starts[middle]! <= offset) low = middle; else high = middle; }
  return low + 1;
}
function sourceCodePointToNormalizedUtf16(text: string, pointOffset: number): number | undefined {
  if (!Number.isInteger(pointOffset) || pointOffset < 0) return undefined;
  let points = 0; let units = 0; let index = 0;
  if (text.startsWith("\uFEFF")) index = 1;
  while (index < text.length) {
    if (points === pointOffset) return units;
    const character = String.fromCodePoint(text.codePointAt(index)!);
    const characterLength = character.length;
    if (character === "\r") {
      points++; units++;
      index += characterLength;
      if (text[index] === "\n") { points++; index++; }
    } else { points++; if (!(index === 0 && character === "\uFEFF")) units += characterLength; index += characterLength; }
  }
  return points === pointOffset ? units : undefined;
}
function validateBlockSlices(text: string, blocks: NarrativeBlock[]): void {
  for (const block of blocks) if (text.slice(block.startOffset, block.endOffset).length !== block.endOffset - block.startOffset) throw new Error("Narrative block range is invalid");
}

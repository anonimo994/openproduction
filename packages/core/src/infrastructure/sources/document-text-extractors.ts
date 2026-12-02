import { Unzip, UnzipInflate, UnzipPassThrough } from "fflate";
import { getDocument } from "pdfjs-dist/legacy/build/pdf.mjs";
import { SaxesParser } from "saxes";

export type PageLocator = { page: number; startOffset: number; endOffset: number };
export type DocumentExtractionResult = { status: "READY" | "NO_TEXT_LAYER" | "PASSWORD_PROTECTED" | "EXTRACTION_FAILED"; text: string; pageCount?: number; paragraphCount?: number; pageLocators?: PageLocator[] };

export const DOCX_EXTRACTOR_VERSION = "fflate@0.8.3+saxes@6.0.0";
export const PDF_EXTRACTOR_VERSION = "pdfjs-dist@6.4.299";
export const DOCX_EXPANDED_LIMIT = 100 * 1024 * 1024;
export const DOCX_ENTRY_LIMIT = 2_048;
export const PDF_PAGE_LIMIT = 2_000;
const EXTRACTED_TEXT_LIMIT = 50 * 1024 * 1024;

export interface DocumentTextExtractor { readonly format: "DOCX" | "PDF"; readonly version: string; extract(bytes: Buffer): Promise<DocumentExtractionResult> }

export class DocxTextExtractor implements DocumentTextExtractor {
  readonly format = "DOCX" as const;
  readonly version = DOCX_EXTRACTOR_VERSION;

  async extract(bytes: Buffer): Promise<DocumentExtractionResult> {
    validateZipContainer(bytes);
    const parts = await readDocxParts(bytes);
    const text = extractDocxParagraphs(parts.get("word/document.xml")!);
    if (Buffer.byteLength(text, "utf8") > EXTRACTED_TEXT_LIMIT) throw new Error("extracted text limit exceeded");
    return { status: text.trim() ? "READY" : "NO_TEXT_LAYER", text, paragraphCount: text ? text.split("\n\n").filter(Boolean).length : 0 };
  }
}

export class PdfTextExtractor implements DocumentTextExtractor {
  readonly format = "PDF" as const;
  readonly version = PDF_EXTRACTOR_VERSION;

  async extract(bytes: Buffer): Promise<DocumentExtractionResult> {
    if (!bytes.subarray(0, 5).equals(Buffer.from("%PDF-"))) throw new Error("invalid PDF signature");
    let task: ReturnType<typeof getDocument> | undefined;
    try {
      task = getDocument({ data: new Uint8Array(bytes), stopAtErrors: true, useSystemFonts: true, verbosity: 0 });
      const document = await task.promise;
      if (document.numPages > PDF_PAGE_LIMIT) throw new Error("PDF page limit exceeded");
      const chunks: string[] = [];
      const pageLocators: PageLocator[] = [];
      let offset = 0;
      for (let pageNumber = 1; pageNumber <= document.numPages; pageNumber++) {
        const page = await document.getPage(pageNumber);
        const content = await page.getTextContent();
        const pageText = content.items.map((item) => "str" in item ? item.str + (item.hasEOL ? "\n" : " ") : "").join("").trim();
        const text = pageText ? `${pageText}\n` : "";
        const length = [...text].length;
        chunks.push(text);
        pageLocators.push({ page: pageNumber, startOffset: offset, endOffset: offset + length });
        offset += length;
        if (Buffer.byteLength(chunks.join(""), "utf8") > EXTRACTED_TEXT_LIMIT) throw new Error("extracted text limit exceeded");
        page.cleanup();
      }
      const text = chunks.join("");
      return { status: text.trim() ? "READY" : "NO_TEXT_LAYER", text, pageCount: document.numPages, pageLocators };
    } catch (error) {
      const name = error instanceof Error ? error.name : "";
      const message = error instanceof Error ? error.message : "";
      if (name === "PasswordException" || /password|encrypted/i.test(message)) return { status: "PASSWORD_PROTECTED", text: "" };
      throw error;
    } finally { await task?.destroy().catch(() => undefined); }
  }
}

function normalizeParagraphText(value: string): string { return value.replace(/\r\n?/g, "\n").replace(/\n{3,}/g, "\n\n").trim(); }

/** Preflight OOXML central-directory metadata before Mammoth inflates anything. No entry is written to disk. */
export function validateZipContainer(bytes: Buffer): void {
  const lowerBound = Math.max(0, bytes.length - 65_557);
  let end = -1;
  for (let offset = bytes.length - 22; offset >= lowerBound; offset--) {
    if (bytes.readUInt32LE(offset) === 0x06054b50) { end = offset; break; }
  }
  if (end < 0 || end + 22 > bytes.length) throw new Error("malformed OOXML ZIP");
  const count = bytes.readUInt16LE(end + 10);
  const directorySize = bytes.readUInt32LE(end + 12);
  let offset = bytes.readUInt32LE(end + 16);
  if (count < 1 || count > DOCX_ENTRY_LIMIT || offset + directorySize > end) throw new Error("unsafe OOXML archive bounds");
  let expanded = 0;
  let hasDocument = false;
  let hasTypes = false;
  for (let index = 0; index < count; index++) {
    if (offset + 46 > end || bytes.readUInt32LE(offset) !== 0x02014b50) throw new Error("malformed OOXML directory");
    const flags = bytes.readUInt16LE(offset + 8);
    const uncompressed = bytes.readUInt32LE(offset + 24);
    const nameLength = bytes.readUInt16LE(offset + 28);
    const extraLength = bytes.readUInt16LE(offset + 30);
    const commentLength = bytes.readUInt16LE(offset + 32);
    const nameEnd = offset + 46 + nameLength;
    const compression = bytes.readUInt16LE(offset + 10);
    if (nameEnd + extraLength + commentLength > end || (flags & 1) !== 0 || (compression !== 0 && compression !== 8)) throw new Error("unsafe OOXML entry");
    const name = bytes.toString("utf8", offset + 46, nameEnd);
    const parts = name.replaceAll("\\", "/").split("/");
    if (name.startsWith("/") || /^[A-Za-z]:/.test(name) || parts.includes("..") || parts.includes(".")) throw new Error("unsafe OOXML entry path");
    expanded += uncompressed;
    if (uncompressed > DOCX_EXPANDED_LIMIT || expanded > DOCX_EXPANDED_LIMIT) throw new Error("OOXML expanded size limit exceeded");
    if (name === "word/document.xml") hasDocument = true;
    if (name === "[Content_Types].xml") hasTypes = true;
    offset = nameEnd + extraLength + commentLength;
  }
  if (!hasDocument || !hasTypes) throw new Error("not a valid DOCX package");
}

async function readDocxParts(bytes: Buffer): Promise<Map<string, Uint8Array>> {
  const needed = new Map<string, Uint8Array>();
  const tasks: Promise<void>[] = [];
  let expanded = 0;
  let count = 0;
  let failure: Error | undefined;
  const unzip = new Unzip((file) => {
    count++;
    if (count > DOCX_ENTRY_LIMIT) { failure = new Error("OOXML entry count limit exceeded"); return; }
    const name = file.name.replaceAll("\\", "/");
    if (name.startsWith("/") || /^[A-Za-z]:/.test(name) || name.split("/").some((part) => part === ".." || part === ".")) { failure = new Error("unsafe OOXML entry path"); return; }
    if (name !== "[Content_Types].xml" && name !== "word/document.xml") return;
    const chunks: Uint8Array[] = [];
    let entryLength = 0;
    const task = new Promise<void>((resolve, reject) => {
      file.ondata = (error, chunk, final) => {
        if (error) { reject(error); return; }
        expanded += chunk.byteLength;
        entryLength += chunk.byteLength;
        if (expanded > DOCX_EXPANDED_LIMIT) { reject(new Error("OOXML expanded size limit exceeded")); return; }
        chunks.push(chunk);
        if (final) { needed.set(name, concatBytes(chunks, entryLength)); resolve(); }
      };
    });
    tasks.push(task);
    try { file.start(); } catch (error) { failure = error instanceof Error ? error : new Error("invalid OOXML compression"); }
  });
  unzip.register(UnzipPassThrough); unzip.register(UnzipInflate);
  try { unzip.push(new Uint8Array(bytes), true); await Promise.all(tasks); }
  catch (error) { throw failure ?? (error instanceof Error ? error : new Error("invalid OOXML ZIP")); }
  if (failure) throw failure;
  if (!needed.has("[Content_Types].xml") || !needed.has("word/document.xml")) throw new Error("missing OOXML document parts");
  return needed;
}

function extractDocxParagraphs(bytes: Uint8Array): string {
  const xml = decodeXml(bytes);
  const parser = new SaxesParser({ xmlns: false });
  const paragraphs: string[] = [];
  let paragraph: string | undefined;
  let insideText = false;
  let text = "";
  let parseError: Error | undefined;
  parser.on("doctype", () => { parseError = new Error("OOXML DTD is not allowed"); });
  parser.on("error", (error) => { parseError = error; });
  parser.on("opentag", (tag) => {
    const local = tag.name.split(":").at(-1);
    if (local === "p") paragraph = "";
    else if (local === "t") insideText = true;
    else if (local === "tab" && paragraph !== undefined) paragraph += "\t";
    else if (local === "br" && paragraph !== undefined) paragraph += "\n";
  });
  parser.on("text", (value) => { if (insideText && paragraph !== undefined) paragraph += value; });
  parser.on("closetag", (tag) => {
    const local = tag.name.split(":").at(-1);
    if (local === "t") insideText = false;
    if (local === "p" && paragraph !== undefined) { paragraphs.push(paragraph); paragraph = undefined; }
  });
  parser.write(xml).close();
  if (parseError) throw parseError;
  text = normalizeParagraphText(paragraphs.join("\n\n"));
  return text;
}

function decodeXml(bytes: Uint8Array): string {
  let decoder = "utf-8"; let offset = 0;
  if (bytes[0] === 0xff && bytes[1] === 0xfe) { decoder = "utf-16le"; offset = 2; }
  else if (bytes[0] === 0xfe && bytes[1] === 0xff) { decoder = "utf-16be"; offset = 2; }
  return new TextDecoder(decoder, { fatal: true }).decode(bytes.subarray(offset));
}

function concatBytes(chunks: Uint8Array[], length: number): Uint8Array {
  const result = new Uint8Array(length); let offset = 0;
  for (const chunk of chunks) { result.set(chunk, offset); offset += chunk.byteLength; }
  return result;
}

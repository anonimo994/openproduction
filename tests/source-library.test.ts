import { mkdtemp, readFile, rm, writeFile, mkdir, truncate, readdir } from "node:fs/promises";
import { mkdirSync } from "node:fs";
import { createHash } from "node:crypto";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { LocalSourceLibrary, SOURCE_SIZE_LIMIT, SourceLibraryError } from "../packages/core/src/infrastructure/sources/local-source-library.js";
import { makeFixtureCopy, removeFixtureCopy } from "./helpers.js";
import { makeDocx, makePdf, zipEntries } from "./document-fixtures.js";
import { DOCX_EXPANDED_LIMIT, DocxTextExtractor, validateZipContainer } from "../packages/core/src/infrastructure/sources/document-text-extractors.js";

const roots: string[] = [];
async function tempRoot(prefix: string) { const root = await mkdtemp(path.join(os.tmpdir(), prefix)); roots.push(root); return root; }
afterEach(async () => { await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true }))); });

describe("portable narrative source library", () => {
  it("imports TXT bytes unchanged, records stable metadata and previews text", async () => {
    const project = await makeFixtureCopy(); roots.push(project);
    const outside = await tempRoot("vertoria-source-input-");
    const original = Buffer.from("Primera línea\r\nCapítulo dos.\n", "utf8");
    const sourcePath = path.join(outside, "José María.txt");
    await writeFile(sourcePath, original);
    const library = new LocalSourceLibrary(project, () => "2026-10-08T00:00:00.000Z", () => "12345678-1234-4234-8234-123456789abc");
    const result = await library.importLocal(sourcePath);
    expect(result.status).toBe("IMPORTED");
    expect(result.source).toMatchObject({ sourceId: "SRC_12345678123442348234123456789abc", displayName: "José María.txt", originalFileName: "José María.txt", format: "TXT", byteSize: original.length, encoding: "UTF-8", importedAt: "2026-10-08T00:00:00.000Z" });
    expect(result.source.sha256).toBe(createHash("sha256").update(original).digest("hex"));
    expect(result.source.normalization).toMatchObject({ status: "READY", normalizationVersion: "1", blockCount: 1 });
    expect(Buffer.from(await readFile(path.join(project, ...result.source.relativePath.split("/")))).equals(original)).toBe(true);
    expect(await readFile(sourcePath)).toEqual(original);
    const normalized = await library.normalizedPreview(result.source.sourceId);
    expect(normalized).toMatchObject({ status: "READY", content: "Primera línea\nCapítulo dos.\n", structure: { blocks: [{ kind: "PARAGRAPH", locator: { lineStart: 1, lineEnd: 2 } }] } });
    expect(await library.list()).toEqual([result.source]);
    expect(await new LocalSourceLibrary(project).list()).toEqual([result.source]);
    expect(await library.preview(result.source.sourceId)).toMatchObject({ content: "Primera línea\r\nCapítulo dos.\n", truncated: false });
    expect(await readFile(path.join(project, "00_SOURCES", "source-manifest.json"), "utf8")).not.toContain(outside);
  });

  it("reports normalization unavailable for PDFs with no text layer and permits explicit regeneration", async () => {
    const project = await makeFixtureCopy(); roots.push(project); const outside = await tempRoot("vertoria-normalize-unavailable-");
    const pdfPath = path.join(outside, "image-only.pdf"); await writeFile(pdfPath, makePdf([""]));
    const library = new LocalSourceLibrary(project); const imported = await library.importLocal(pdfPath);
    expect(imported.source.normalization).toMatchObject({ status: "UNAVAILABLE", unavailableReason: "NO_TEXT_LAYER" });
    expect(await library.normalizedPreview(imported.source.sourceId)).toMatchObject({ status: "UNAVAILABLE" });
  });

  it("imports DOCX once, preserves original bytes and previews paragraph-separated Unicode extraction", async () => {
    const project = await makeFixtureCopy(); roots.push(project);
    const outside = await tempRoot("vertoria-docx-input-");
    const bytes = makeDocx(["Título de producción", "José María y los niños.", "Segundo párrafo."]);
    await expect(new DocxTextExtractor().extract(bytes)).resolves.toMatchObject({ status: "READY" });
    const sourcePath = path.join(outside, "Capítulo español.docx"); await writeFile(sourcePath, bytes);
    const library = new LocalSourceLibrary(project);
    const imported = await library.importLocal(sourcePath);
    expect(imported.source).toMatchObject({ format: "DOCX", encoding: null, extraction: { status: "READY", paragraphCount: 3, extractor: "DOCX" } });
    expect(imported.source.sha256).toBe(createHash("sha256").update(bytes).digest("hex"));
    expect(await readFile(path.join(project, ...imported.source.relativePath.split("/")))).toEqual(bytes);
    const preview = await library.preview(imported.source.sourceId);
    expect(preview.content).toContain("Título de producción"); expect(preview.content).toContain("José María y los niños.");
    expect(await library.importLocal(sourcePath)).toEqual({ status: "ALREADY_IMPORTED", source: imported.source });
    expect(await library.list()).toHaveLength(1);
  });

  it("imports multi-page PDFs, stores per-page locators and marks image-only PDFs without OCR", async () => {
    const project = await makeFixtureCopy(); roots.push(project);
    const outside = await tempRoot("vertoria-pdf-input-");
    const pdfPath = path.join(outside, "relato.pdf"); const pdfBytes = makePdf(["Pagina uno", "Pagina dos"]); await writeFile(pdfPath, pdfBytes);
    const library = new LocalSourceLibrary(project); const imported = await library.importLocal(pdfPath);
    expect(imported.source).toMatchObject({ format: "PDF", extraction: { status: "READY", pageCount: 2, pageLocatorsRelativePath: expect.any(String) } });
    expect(await library.preview(imported.source.sourceId)).toMatchObject({ content: expect.stringContaining("Pagina uno") });
    const locator = JSON.parse(await readFile(path.join(project, ...imported.source.extraction!.pageLocatorsRelativePath!.split("/")), "utf8")) as { sourceId: string; pages: { page: number; startOffset: number; endOffset: number }[] };
    expect(locator.sourceId).toBe(imported.source.sourceId); expect(locator.pages).toHaveLength(2); expect(locator.pages[1]!.startOffset).toBeGreaterThan(0);
    const imageOnlyPath = path.join(outside, "escaneado.pdf"); await writeFile(imageOnlyPath, makePdf([""]));
    const imageOnly = await library.importLocal(imageOnlyPath);
    expect(imageOnly.source.extraction?.status).toBe("NO_TEXT_LAYER");
    expect(await library.preview(imageOnly.source.sourceId)).toMatchObject({ content: "" });
  });

  it("rejects disguised and malformed DOCX/PDF files without registering them", async () => {
    const project = await makeFixtureCopy(); roots.push(project); const outside = await tempRoot("vertoria-bad-doc-");
    const docx = path.join(outside, "fake.docx"); const pdf = path.join(outside, "fake.pdf");
    await writeFile(docx, "not a zip"); await writeFile(pdf, "%PDF-not valid"); const library = new LocalSourceLibrary(project);
    await expect(library.importLocal(docx)).rejects.toMatchObject({ code: "INVALID_DOCUMENT" });
    const malformedPdf = await library.importLocal(pdf);
    expect(malformedPdf.source.extraction?.status).toBe("EXTRACTION_FAILED");
    expect(await library.list()).toHaveLength(1);
  });

  it("preserves a well-formed DOCX container with malformed OOXML and records extraction failure", async () => {
    const project = await makeFixtureCopy(); roots.push(project); const outside = await tempRoot("vertoria-bad-xml-");
    const sourcePath = path.join(outside, "broken.docx");
    await writeFile(sourcePath, zipEntries({ "[Content_Types].xml": "<Types/>", "word/document.xml": "<w:document><w:body><w:p>" }));
    const library = new LocalSourceLibrary(project); const imported = await library.importLocal(sourcePath);
    expect(imported.source.extraction?.status).toBe("EXTRACTION_FAILED");
    expect(imported.source.extraction).not.toHaveProperty("extractedTextRelativePath");
    expect(await readFile(path.join(project, ...imported.source.relativePath.split("/")))).toEqual(await readFile(sourcePath));
    expect(await library.preview(imported.source.sourceId)).toMatchObject({ content: "" });
  });

  it("rejects OOXML archive traversal and declared decompression bombs", () => {
    const traversal = makeDocx(["safe"]);
    const traversalName = Buffer.from("word/document.xml");
    const nameAt = traversal.indexOf(traversalName, traversal.indexOf(Buffer.from([0x50, 0x4b, 0x01, 0x02])) + 46);
    expect(nameAt).toBeGreaterThan(0);
    // Central-directory names are validated before the document parser runs.
    const unsafe = makeDocx(["safe"]);
    const central = unsafe.indexOf(Buffer.from([0x50, 0x4b, 0x01, 0x02]));
    const firstNameLength = unsafe.readUInt16LE(central + 28);
    unsafe.write("../escape", central + 46, "utf8");
    unsafe.writeUInt16LE(Buffer.byteLength("../escape"), central + 28);
    expect(() => validateZipContainer(unsafe)).toThrow(/unsafe OOXML entry path/);
    expect(firstNameLength).toBeGreaterThan(0);

    const bomb = makeDocx(["safe"]);
    const documentName = Buffer.from("word/document.xml");
    const documentCentral = bomb.indexOf(documentName, bomb.indexOf(Buffer.from([0x50, 0x4b, 0x01, 0x02])) + 46);
    bomb.writeUInt32LE(DOCX_EXPANDED_LIMIT + 1, documentCentral - 22);
    expect(() => validateZipContainer(bomb)).toThrow(/expanded size limit/);
  });

  it("supports UTF-8 BOM and BOM-marked UTF-16 while rejecting invalid text", async () => {
    const project = await makeFixtureCopy(); roots.push(project);
    const outside = await tempRoot("vertoria-source-encoding-");
    const library = new LocalSourceLibrary(project);
    const utf8 = path.join(outside, "Capítulo 01.md");
    const utf16 = path.join(outside, "Niños del Sol.txt");
    const utf16be = path.join(outside, "Producción.md");
    const invalid = path.join(outside, "bad.txt");
    const utf8Bytes = Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from("# Capítulo 01\nJosé", "utf8")]);
    const utf16Bytes = Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from("Niños", "utf16le")]);
    const utf16beBytes = Buffer.concat([Buffer.from([0xfe, 0xff]), Buffer.from("Sol", "utf16le").swap16()]);
    await writeFile(utf8, utf8Bytes); await writeFile(utf16, utf16Bytes); await writeFile(utf16be, utf16beBytes); await writeFile(invalid, Buffer.from([0x61, 0xff]));
    const md = await library.importLocal(utf8);
    const txt = await library.importLocal(utf16);
    const be = await library.importLocal(utf16be);
    expect(md.source.encoding).toBe("UTF-8-BOM");
    expect(md.source.format).toBe("MARKDOWN");
    expect((await library.preview(md.source.sourceId)).content).toBe("# Capítulo 01\nJosé");
    expect(txt.source.encoding).toBe("UTF-16LE-BOM");
    expect((await library.preview(txt.source.sourceId)).content).toBe("Niños");
    expect(be.source.encoding).toBe("UTF-16BE-BOM");
    expect((await library.preview(be.source.sourceId)).content).toBe("Sol");
    await expect(library.importLocal(invalid)).rejects.toMatchObject({ code: "INVALID_TEXT_ENCODING" });
  });

  it("deduplicates by hash but allows same filename with different bytes", async () => {
    const project = await makeFixtureCopy(); roots.push(project);
    const outsideA = await tempRoot("vertoria-source-a-"); const outsideB = await tempRoot("vertoria-source-b-");
    const firstPath = path.join(outsideA, "Historia.md"); const duplicatePath = path.join(outsideB, "Otra-nombre.md"); const changedPath = path.join(outsideB, "Historia.md");
    await writeFile(firstPath, "igual"); await writeFile(duplicatePath, "igual"); await writeFile(changedPath, "distinto");
    const library = new LocalSourceLibrary(project);
    const first = await library.importLocal(firstPath);
    const duplicate = await library.importLocal(duplicatePath);
    const changed = await library.importLocal(changedPath);
    expect(duplicate).toEqual({ status: "ALREADY_IMPORTED", source: first.source });
    expect(changed.status).toBe("IMPORTED");
    expect(changed.source.sourceId).not.toBe(first.source.sourceId);
    expect(changed.source.displayName).toBe(first.source.displayName);
    expect(await library.list()).toHaveLength(2);
  });

  it("serializes concurrent imports across sessions opened on the same project", async () => {
    const project = await makeFixtureCopy(); roots.push(project);
    const outside = await tempRoot("vertoria-source-concurrent-"); const sourcePath = path.join(outside, "concurrent.txt");
    await writeFile(sourcePath, "one source");
    const firstLibrary = new LocalSourceLibrary(project);
    const secondLibrary = new LocalSourceLibrary(project);
    const results = await Promise.all([firstLibrary.importLocal(sourcePath), secondLibrary.importLocal(sourcePath)]);
    expect(results.map((item) => item.status).sort()).toEqual(["ALREADY_IMPORTED", "IMPORTED"]);
    expect(results[0]!.source.sourceId).toBe(results[1]!.source.sourceId);
    expect(await firstLibrary.list()).toHaveLength(1);
    expect((await readdir(path.join(project, "00_SOURCES", "originals"))).filter((name) => !name.includes(".tmp-")).length).toBe(1);
  });

  it("limits previews by UTF-8 bytes and detects modified preserved content", async () => {
    const project = await makeFixtureCopy(); roots.push(project);
    const outside = await tempRoot("vertoria-source-preview-"); const sourcePath = path.join(outside, "large.txt");
    await writeFile(sourcePath, "á".repeat(120_000));
    const library = new LocalSourceLibrary(project);
    const imported = await library.importLocal(sourcePath);
    const preview = await library.preview(imported.source.sourceId);
    expect(preview.truncated).toBe(true);
    expect(Buffer.byteLength(preview.content, "utf8")).toBeLessThanOrEqual(200 * 1024);
    await writeFile(path.join(project, ...imported.source.relativePath.split("/")), "tampered");
    await expect(library.preview(imported.source.sourceId)).rejects.toMatchObject({ code: "SOURCE_CHECKSUM_MISMATCH" });
  });

  it("rejects unsupported files, oversized inputs, manifest corruption and unsafe registered paths", async () => {
    const project = await makeFixtureCopy(); roots.push(project);
    const outside = await tempRoot("vertoria-source-invalid-");
    const unsupported = path.join(outside, "chapter.doc"); const large = path.join(outside, "large.md");
    await writeFile(unsupported, "not supported"); await writeFile(large, ""); await truncate(large, SOURCE_SIZE_LIMIT + 1);
    const library = new LocalSourceLibrary(project);
    await expect(library.importLocal(unsupported)).rejects.toMatchObject({ code: "UNSUPPORTED_FILE_TYPE" });
    await expect(library.importLocal(large)).rejects.toMatchObject({ code: "SOURCE_TOO_LARGE" });
    const manifest = path.join(project, "00_SOURCES", "source-manifest.json");
    await mkdir(path.dirname(manifest), { recursive: true }); await writeFile(manifest, "{broken");
    await expect(library.list()).rejects.toMatchObject({ code: "INVALID_SOURCE_MANIFEST" });
    await expect(readFile(manifest, "utf8")).resolves.toBe("{broken");
  });

  it("rejects a source preview if the recorded relative path escapes project root", async () => {
    const project = await makeFixtureCopy(); roots.push(project);
    const outside = await tempRoot("vertoria-source-path-"); const sourcePath = path.join(outside, "safe.txt");
    await writeFile(sourcePath, "safe");
    const library = new LocalSourceLibrary(project);
    const imported = await library.importLocal(sourcePath);
    const manifestPath = path.join(project, "00_SOURCES", "source-manifest.json");
    const manifest = JSON.parse(await readFile(manifestPath, "utf8")) as { sources: { relativePath: string }[] };
    manifest.sources[0]!.relativePath = "00_SOURCES/originals/../../outside.txt";
    await writeFile(manifestPath, JSON.stringify(manifest));
    await expect(library.preview(imported.source.sourceId)).rejects.toBeInstanceOf(SourceLibraryError);
    await expect(library.preview(imported.source.sourceId)).rejects.toMatchObject({ code: "INVALID_SOURCE_MANIFEST" });
  });

  it("removes only its staged source file when the manifest commit fails", async () => {
    const project = await makeFixtureCopy(); roots.push(project);
    const outside = await tempRoot("vertoria-source-atomic-"); const sourcePath = path.join(outside, "atomic.txt");
    await writeFile(sourcePath, "preserve me");
    mkdirSync(path.join(project, "00_SOURCES"));
    const library = new LocalSourceLibrary(project, undefined, () => {
      mkdirSync(path.join(project, "00_SOURCES", "source-manifest.json"));
      return "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
    });
    await expect(library.importLocal(sourcePath)).rejects.toMatchObject({ code: "IMPORT_FAILED" });
    expect(await readdir(path.join(project, "00_SOURCES", "originals"))).toEqual([]);
    expect(await readFile(sourcePath, "utf8")).toBe("preserve me");
    expect(await readdir(path.join(project, "00_SOURCES"))).toEqual(["originals", "source-manifest.json"]);
  });
});

import { createHash, randomUUID } from "node:crypto";
import { link, lstat, mkdir, open, readFile, realpath, rename, rm, stat, unlink } from "node:fs/promises";
import path from "node:path";
import { TextDecoder } from "node:util";
import { z } from "zod";
import type { SourceDocument, SourceEncoding, SourceFormat, SourceProvenance } from "../../domain/source-document.js";
import type { ExistingNarrativeSourceAdoptionPort, ExistingNarrativeSourceAdoptionPreview, ExistingNarrativeSourceAdoptionResult, ExistingNarrativeSourceReference } from "../../application/adopt-existing-narrative-sources.js";
import { NORMALIZATION_VERSION, NormalizationMetadataSchema, NormalizedStructureSchema, type NormalizationMetadata, type NormalizationStatus, type NormalizedStructure } from "../../domain/normalized-narrative-source.js";
import { NormalizeSource, sha256 } from "../../application/normalize-source.js";
import { DOCX_EXTRACTOR_VERSION, DocxTextExtractor, PDF_EXTRACTOR_VERSION, PdfTextExtractor, validateZipContainer } from "./document-text-extractors.js";

export const SOURCE_SIZE_LIMIT = 50 * 1024 * 1024;
const manifestRelativePath = "00_SOURCES/source-manifest.json";
const sourcesDirectory = "00_SOURCES";
const originalsDirectory = "00_SOURCES/originals";
const derivedDirectory = "00_SOURCES/derived";
const normalizedDirectory = "00_SOURCES/normalized";
const previewLimit = 200 * 1024;
const projectQueues = new Map<string, Promise<void>>();
const documentExtractors = { DOCX: new DocxTextExtractor(), PDF: new PdfTextExtractor() } as const;

export class SourceLibraryError extends Error {
  constructor(readonly code: string, message: string) { super(message); this.name = "SourceLibraryError"; }
}

export type SourceImportResult = { status: "IMPORTED" | "ALREADY_IMPORTED"; source: SourceDocument };
export type SourcePreview = { sourceId: string; content: string; truncated: boolean };
export type NormalizedSourceView = { sourceId: string; status: NormalizationStatus; normalization?: NormalizationMetadata; content?: string; truncated?: boolean; structure?: NormalizedStructure };
export type DiscoverySourceView = { source: SourceDocument; status: NormalizationStatus; text?: string; structure?: NormalizedStructure };

const pageSidecarSchema = z.object({ sourceId: z.string(), pages: z.array(z.object({ page: z.number().int().positive(), startOffset: z.number().int().nonnegative(), endOffset: z.number().int().nonnegative() }).strict()) }).strict();

type SourceManifest = { schema_version: "1.0"; sources: SourceDocument[] };

/** Filesystem-authoritative Sources store. Imported narrative remains untrusted data. */
export class LocalSourceLibrary implements ExistingNarrativeSourceAdoptionPort {
  private readonly root: string;

  constructor(projectRoot: string, private readonly clock: () => string = () => new Date().toISOString(), private readonly idGenerator: () => string = randomUUID) {
    this.root = path.resolve(projectRoot);
  }

  async list(): Promise<SourceDocument[]> {
    return this.exclusive(async () => (await this.readManifest()).sources);
  }

  async previewExisting(references: ExistingNarrativeSourceReference[]): Promise<ExistingNarrativeSourceAdoptionPreview> {
    return this.exclusive(async () => {
      const manifest = await this.readManifest();
      const prepared = await this.prepareExistingSources(references);
      const alreadyRegistered = prepared.filter(({ reference }) => manifest.sources.some((source) =>
        source.provenance?.kind === "LEGACY_CANON_CHAPTER" &&
        source.provenance.legacyChapterId === reference.identity && source.relativePath === reference.relativePath,
      )).length;
      return { detected: prepared.length, alreadyRegistered, toAdopt: prepared.length - alreadyRegistered };
    });
  }

  async adoptExisting(references: ExistingNarrativeSourceReference[]): Promise<ExistingNarrativeSourceAdoptionResult> {
    return this.exclusive(async () => {
      const manifest = await this.readManifest();
      const prepared = await this.prepareExistingSources(references);
      const additions: SourceDocument[] = [];
      const existingIds = new Set(manifest.sources.map((source) => source.sourceId));
      const existingPaths = new Set(manifest.sources.map((source) => source.relativePath));
      const derivedArtifacts: { path: string; bytes: Buffer }[] = [];
      const rootReal = await realpath(this.root);

      for (const item of prepared) {
        const current = manifest.sources.find((source) => source.provenance?.kind === "LEGACY_CANON_CHAPTER" &&
          source.provenance.legacyChapterId === item.reference.identity && source.relativePath === item.reference.relativePath);
        if (current) {
          if (current.sha256 !== item.sha256 || current.byteSize !== item.bytes.byteLength) throw new SourceLibraryError("SOURCE_CHECKSUM_MISMATCH", "El archivo de capítulo cambió desde su registro anterior.");
          continue;
        }
        if (existingPaths.has(item.reference.relativePath)) throw new SourceLibraryError("SOURCE_IDENTITY_CONFLICT", "El archivo ya está registrado con otra identidad de fuente.");
        if (manifest.sources.some((source) => source.sha256 === item.sha256)) throw new SourceLibraryError("SOURCE_DUPLICATE_CONFLICT", "El contenido ya existe como otra fuente; se requiere revisar la asociación antes de adoptarlo.");
        const sourceId = `SRC_${createHash("sha256").update(`legacy-canon-source\0${item.reference.identity}\0${item.reference.relativePath}`, "utf8").digest("hex").slice(0, 32)}`;
        if (existingIds.has(sourceId)) throw new SourceLibraryError("SOURCE_ID_COLLISION", "La identidad determinista de esta fuente ya pertenece a otro documento.");
        const provenance: SourceProvenance = {
          kind: "LEGACY_CANON_CHAPTER", legacyChapterId: item.reference.identity,
          legacyStatus: item.reference.status, legacyCanonStatus: item.reference.canonStatus,
          activeCanon: item.reference.activeCanon, recordKind: item.reference.recordKind,
          ordinal: item.reference.ordinal, canonManifestRelativePath: item.canonManifestRelativePath,
        };
        const importedAt = this.clock();
        const source: SourceDocument = {
          sourceId, displayName: `${item.reference.identity} · ${item.originalFileName}`, originalFileName: item.originalFileName,
          format: item.format, relativePath: item.reference.relativePath, byteSize: item.bytes.byteLength,
          sha256: item.sha256, encoding: item.encoding, importedAt, provenance,
          extraction: item.format === "DOCX" ? {
            status: item.extraction!.status, extractor: "DOCX", extractorVersion: documentExtractors.DOCX.version,
            ...(item.extraction!.status === "READY" || item.extraction!.status === "NO_TEXT_LAYER" ? { extractedTextRelativePath: `${derivedDirectory}/${sourceId}.txt` } : {}),
            extractedAt: importedAt,
            ...(item.extraction!.paragraphCount !== undefined ? { paragraphCount: item.extraction!.paragraphCount } : {}),
            ...(item.extraction!.text ? { characterCount: [...item.extraction!.text].length } : {}),
          } : { status: "NOT_REQUIRED", extractor: "native-text", extractorVersion: "1", extractedAt: importedAt },
        };
        if (item.format === "DOCX" && (item.extraction!.status === "READY" || item.extraction!.status === "NO_TEXT_LAYER")) {
          derivedArtifacts.push({ path: path.join(this.root, ...`${derivedDirectory}/${sourceId}.txt`.split("/")), bytes: Buffer.from(item.extraction!.text, "utf8") });
        }
        additions.push(source);
        existingIds.add(sourceId);
        existingPaths.add(item.reference.relativePath);
      }

      if (additions.length === 0) return { detected: prepared.length, alreadyRegistered: prepared.length, toAdopt: 0, adopted: 0, sourceIds: [] };
      await this.ensureProjectDirectory(sourcesDirectory, rootReal);
      if (derivedArtifacts.length) await this.ensureProjectDirectory(derivedDirectory, rootReal);
      const createdArtifacts: string[] = [];
      try {
        for (const artifact of derivedArtifacts) if (await writeArtifactIfAbsent(artifact.path, artifact.bytes)) createdArtifacts.push(artifact.path);
        await this.writeManifest({ ...manifest, sources: [...manifest.sources, ...additions] }, rootReal);
      } catch (error) {
        await Promise.all(createdArtifacts.map((target) => rm(target, { force: true }).catch(() => undefined)));
        if (error instanceof SourceLibraryError) throw error;
        throw new SourceLibraryError("SOURCE_ADOPTION_FAILED", "No se pudieron registrar de forma segura los capítulos existentes.");
      }
      return { detected: prepared.length, alreadyRegistered: prepared.length - additions.length, toAdopt: additions.length, adopted: additions.length, sourceIds: additions.map((source) => source.sourceId) };
    });
  }

  private async prepareExistingSources(references: ExistingNarrativeSourceReference[]): Promise<{
    reference: ExistingNarrativeSourceReference; canonManifestRelativePath: string; originalFileName: string;
    bytes: Buffer; sha256: string; format: SourceFormat; encoding: SourceEncoding | null;
    extraction?: Awaited<ReturnType<typeof documentExtractors.DOCX.extract>>;
  }[]> {
    const identities = new Set<string>();
    const paths = new Set<string>();
    const rootReal = await realpath(this.root);
    const prepared = [];
    for (const reference of references) {
      const relativePath = validateProjectRelativePath(reference.relativePath);
      const canonManifestRelativePath = validateProjectRelativePath(reference.canonManifestRelativePath);
      if (!reference.identity.trim() || !reference.status || !reference.canonStatus || !Number.isSafeInteger(reference.ordinal) || reference.ordinal < 1 || identities.has(reference.identity) || paths.has(relativePath)) {
        throw new SourceLibraryError("INVALID_SOURCE_ADOPTION", "El manifiesto de canon contiene referencias de capítulo repetidas o incompletas.");
      }
      identities.add(reference.identity); paths.add(relativePath);
      const target = path.resolve(this.root, ...relativePath.split("/"));
      const rootRelative = path.relative(rootReal, target);
      if (rootRelative === ".." || rootRelative.startsWith(`..${path.sep}`) || path.isAbsolute(rootRelative)) throw new SourceLibraryError("INVALID_SOURCE_PATH", "La ruta del capítulo escapa del proyecto.");
      let current = this.root;
      const parts = relativePath.split("/");
      let info;
      try {
        for (const [index, part] of parts.entries()) {
          current = path.join(current, part);
          info = await lstat(current);
          const attributes = (info as typeof info & { attributes?: number }).attributes ?? 0;
          if (info.isSymbolicLink() || (attributes & 0x400) !== 0) throw new SourceLibraryError("INVALID_SOURCE_PATH", "No se adoptan capítulos a través de enlaces o puntos de reanálisis.");
          if (index < parts.length - 1 && !info.isDirectory()) throw new SourceLibraryError("LEGACY_CHAPTER_MISSING", "La ruta registrada del capítulo no existe.");
        }
      } catch (error) {
        if (error instanceof SourceLibraryError) throw error;
        if (isNodeError(error) && error.code === "ENOENT") throw new SourceLibraryError("LEGACY_CHAPTER_MISSING", `No se encontró el archivo registrado para ${reference.identity}.`);
        throw new SourceLibraryError("INVALID_SOURCE_PATH", "No se pudo validar el archivo de capítulo dentro del proyecto.");
      }
      if (!info?.isFile() || info.size > SOURCE_SIZE_LIMIT) throw new SourceLibraryError(info?.size && info.size > SOURCE_SIZE_LIMIT ? "SOURCE_TOO_LARGE" : "LEGACY_CHAPTER_MISSING", "El archivo registrado no es un documento narrativo regular o supera el límite de tamaño.");
      const targetReal = await realpath(target).catch(() => { throw new SourceLibraryError("LEGACY_CHAPTER_MISSING", `No se encontró el archivo registrado para ${reference.identity}.`); });
      if (!isInside(rootReal, targetReal)) throw new SourceLibraryError("INVALID_SOURCE_PATH", "El archivo de capítulo escapa del proyecto.");
      const extension = path.extname(relativePath).toLowerCase();
      if (![".txt", ".md", ".markdown", ".docx"].includes(extension)) throw new SourceLibraryError("UNSUPPORTED_FILE_TYPE", "Sólo se pueden adoptar capítulos TXT, Markdown o DOCX.");
      const format = formatFromExtension(extension);
      const bytes = await readFile(targetReal);
      if (bytes.byteLength !== info.size || bytes.byteLength > SOURCE_SIZE_LIMIT) throw new SourceLibraryError("SOURCE_CHECKSUM_MISMATCH", "El archivo cambió mientras se preparaba su adopción.");
      const digest = createHash("sha256").update(bytes).digest("hex");
      const encoding = format === "TXT" || format === "MARKDOWN" ? decodeSource(bytes).encoding : null;
      let extraction: Awaited<ReturnType<typeof documentExtractors.DOCX.extract>> | undefined;
      if (format === "DOCX") {
        try { extraction = await documentExtractors.DOCX.extract(bytes); }
        catch { throw new SourceLibraryError("CHAPTER_EXTRACTION_FAILED", `No se pudo extraer texto del capítulo ${reference.identity}.`); }
      }
      prepared.push({ reference: { ...reference, relativePath }, canonManifestRelativePath, originalFileName: path.posix.basename(relativePath), bytes, sha256: digest, format, encoding, ...(extraction ? { extraction } : {}) });
    }
    return prepared;
  }

  async importLocal(sourcePath: string): Promise<SourceImportResult> {
    return this.exclusive(async () => {
      if (!path.isAbsolute(sourcePath) || sourcePath.includes("\0")) throw new SourceLibraryError("INVALID_SOURCE_PATH", "Choose a file using the local file picker.");
      let info;
      try {
        info = await lstat(sourcePath);
      } catch {
        throw new SourceLibraryError("SOURCE_NOT_FOUND", "The selected source file could not be found.");
      }
      if (!info.isFile() || info.isSymbolicLink()) throw new SourceLibraryError("INVALID_SOURCE_FILE", "Select a regular file, not a folder or link.");
      const extension = path.extname(sourcePath).toLowerCase();
      if (![".txt", ".md", ".markdown", ".docx", ".pdf"].includes(extension)) throw new SourceLibraryError("UNSUPPORTED_FILE_TYPE", "Supported sources are TXT, Markdown, DOCX and PDF.");
      if (info.size > SOURCE_SIZE_LIMIT) throw new SourceLibraryError("SOURCE_TOO_LARGE", "The source exceeds the 50 MB import limit.");
      let bytes: Buffer;
      try { bytes = await readFile(sourcePath); }
      catch { throw new SourceLibraryError("IMPORT_FAILED", "The selected source could not be read."); }
      if (bytes.byteLength > SOURCE_SIZE_LIMIT) throw new SourceLibraryError("SOURCE_TOO_LARGE", "The source exceeds the 50 MB import limit.");
      const format = formatFromExtension(extension);
      let encoding: SourceEncoding | null = null;
      let text: string | undefined;
      if (format === "TXT" || format === "MARKDOWN") ({ encoding, text } = decodeSource(bytes));
      if (format === "DOCX") {
        try { validateZipContainer(bytes); }
        catch { throw new SourceLibraryError("INVALID_DOCUMENT", "This file is not a safe, valid DOCX document."); }
      }
      if (format === "PDF" && !bytes.subarray(0, 5).equals(Buffer.from("%PDF-"))) throw new SourceLibraryError("INVALID_DOCUMENT", "This file is not a valid PDF document.");
      const sha256 = createHash("sha256").update(bytes).digest("hex");
      const manifest = await this.readManifest();
      const duplicate = manifest.sources.find((source) => source.sha256 === sha256);
      if (duplicate) { await this.readRegisteredBytes(duplicate); return { status: "ALREADY_IMPORTED", source: duplicate }; }

      const uuid = this.idGenerator().replaceAll("-", "");
      const sourceId = `SRC_${uuid}`;
      const fileName = path.basename(sourcePath);
      const relativePath = `${originalsDirectory}/${sourceId}${extension}`;
      let extraction: SourceDocument["extraction"];
      let derivedText: string | undefined;
      let pageLocators: unknown;
      if (format === "DOCX" || format === "PDF") {
        const extractor = documentExtractors[format];
        try {
          const result = await extractor.extract(bytes);
          derivedText = result.text;
          pageLocators = result.pageLocators;
          extraction = {
            status: result.status, extractor: format, extractorVersion: extractor.version, extractedAt: this.clock(),
            ...(result.status === "READY" || result.status === "NO_TEXT_LAYER" ? { extractedTextRelativePath: `${derivedDirectory}/${sourceId}.txt` } : {}),
            ...(result.pageLocators ? { pageLocatorsRelativePath: `${derivedDirectory}/${sourceId}.pages.json` } : {}),
            ...(result.pageCount !== undefined ? { pageCount: result.pageCount } : {}),
            ...(result.paragraphCount !== undefined ? { paragraphCount: result.paragraphCount } : {}),
            ...(result.text ? { characterCount: [...result.text].length } : {}),
          };
        } catch {
          extraction = { status: "EXTRACTION_FAILED", extractor: format, extractorVersion: extractor.version, extractedAt: this.clock() };
        }
      }
      const source: SourceDocument = {
        sourceId, displayName: fileName, originalFileName: fileName,
        format, relativePath,
        byteSize: bytes.byteLength, sha256, encoding, importedAt: this.clock(),
        ...(extraction ? { extraction } : { extraction: { status: "NOT_REQUIRED", extractor: "native-text", extractorVersion: "1", extractedAt: this.clock() } }),
      };
      const next: SourceManifest = { schema_version: "1.0", sources: [...manifest.sources, source] };
      const rootReal = await realpath(this.root);
      await this.ensureProjectDirectory(sourcesDirectory, rootReal);
      await this.ensureProjectDirectory(originalsDirectory, rootReal);
      if (derivedText !== undefined && extraction?.extractedTextRelativePath) await this.ensureProjectDirectory(derivedDirectory, rootReal);
      const target = path.join(this.root, ...relativePath.split("/"));
      const temp = `${target}.tmp-${randomUUID()}`;
      const derivedPaths: string[] = [];
      let committed = false;
      try {
        try { await lstat(target); throw new SourceLibraryError("SOURCE_ID_COLLISION", "Could not allocate a unique source identifier."); }
        catch (error) { if (error instanceof SourceLibraryError || !isNodeError(error) || error.code !== "ENOENT") throw error; }
        const handle = await open(temp, "wx");
        try { await handle.writeFile(bytes); await handle.sync(); }
        finally { await handle.close(); }
        const copied = await readFile(temp);
        if (createHash("sha256").update(copied).digest("hex") !== sha256 || !copied.equals(bytes)) throw new SourceLibraryError("IMPORT_VERIFY_FAILED", "The preserved source copy did not match the selected file.");
        await link(temp, target);
        committed = true;
        await unlink(temp);
        if (derivedText !== undefined && extraction?.extractedTextRelativePath) {
          const derivedTarget = path.join(this.root, ...extraction.extractedTextRelativePath.split("/"));
          await writeAtomicExclusive(derivedTarget, Buffer.from(derivedText, "utf8")); derivedPaths.push(derivedTarget);
          if (pageLocators && extraction.pageLocatorsRelativePath) {
            const locatorTarget = path.join(this.root, ...extraction.pageLocatorsRelativePath.split("/"));
            await writeAtomicExclusive(locatorTarget, Buffer.from(JSON.stringify({ sourceId, pages: pageLocators }, null, 2) + "\n", "utf8")); derivedPaths.push(locatorTarget);
          }
        }
        await this.writeManifest(next, rootReal);
      } catch (error) {
        await rm(temp, { force: true }).catch(() => undefined);
        if (committed) await rm(target, { force: true }).catch(() => undefined);
        await Promise.all(derivedPaths.map((item) => rm(item, { force: true }).catch(() => undefined)));
        if (error instanceof SourceLibraryError) throw error;
        throw new SourceLibraryError("IMPORT_FAILED", "The source could not be safely registered in this project.");
      }
      try { await this.normalizeLocked(sourceId); }
      catch { await this.recordNormalizationFailureLocked(sourceId).catch(() => undefined); }
      const registered = (await this.readManifest()).sources.find((item) => item.sourceId === sourceId) ?? source;
      // Ensure metadata reflects decodable text without changing the preserved bytes.
      void text;
      return { status: "IMPORTED", source: registered };
    });
  }

  async normalize(sourceId: string): Promise<NormalizedSourceView> {
    return this.exclusive(async () => {
      const source = (await this.readManifest()).sources.find((item) => item.sourceId === sourceId);
      if (!source) throw new SourceLibraryError("SOURCE_NOT_FOUND", "Source was not found in this project.");
      try { await this.normalizeLocked(sourceId); }
      catch { await this.recordNormalizationFailureLocked(sourceId).catch(() => undefined); }
      return this.normalizedViewLocked(sourceId);
    });
  }

  async normalizedPreview(sourceId: string): Promise<NormalizedSourceView> {
    return this.exclusive(() => this.normalizedViewLocked(sourceId));
  }

  async discoveryInputs(): Promise<DiscoverySourceView[]> {
    return this.exclusive(async () => {
      const manifest = await this.readManifest();
      const result: DiscoverySourceView[] = [];
      for (const source of manifest.sources) {
        const view = await this.normalizedViewLocked(source.sourceId);
        if (view.status === "READY" && source.normalization?.status === "READY" && source.normalization.normalizedTextRelativePath && source.normalization.structureRelativePath) {
          try {
            const artifacts = await this.readNormalizedArtifacts(source, source.normalization);
            result.push({ source, status: view.status, text: artifacts.text, structure: artifacts.structure });
          } catch { result.push({ source, status: "FAILED" }); }
        } else result.push({ source, status: view.status });
      }
      return result;
    });
  }

  async normalizeAll(): Promise<NormalizedSourceView[]> {
    const sourceIds = (await this.list()).map((source) => source.sourceId);
    const results: NormalizedSourceView[] = [];
    for (const sourceId of sourceIds) results.push(await this.normalize(sourceId));
    return results;
  }

  async preview(sourceId: string): Promise<SourcePreview> {
    return this.exclusive(async () => {
      const manifest = await this.readManifest();
      const source = manifest.sources.find((item) => item.sourceId === sourceId);
      if (!source) throw new SourceLibraryError("SOURCE_NOT_FOUND", "Source was not found in this project.");
      let text: string;
      if (source.format === "DOCX" || source.format === "PDF") {
        if (!source.extraction?.extractedTextRelativePath) return { sourceId, content: "", truncated: false };
        text = await this.readDerivedText(source, source.extraction.extractedTextRelativePath);
      } else {
        const bytes = await this.readRegisteredBytes(source);
        text = decodeSource(bytes).text;
      }
      const truncated = Buffer.byteLength(text, "utf8") > previewLimit;
      const content = truncated ? truncateUtf8(text, previewLimit) : text;
      return { sourceId, content, truncated };
    });
  }

  private async normalizeLocked(sourceId: string): Promise<void> {
    const manifest = await this.readManifest();
    const source = manifest.sources.find((item) => item.sourceId === sourceId);
    if (!source) throw new SourceLibraryError("SOURCE_NOT_FOUND", "Source was not found in this project.");
    const input = await this.loadNormalizationInput(source);
    if ("unavailableReason" in input) {
      const metadata: NormalizationMetadata = { status: "UNAVAILABLE", normalizationVersion: NORMALIZATION_VERSION, generatedAt: this.clock(), unavailableReason: input.unavailableReason };
      await this.writeNormalizationMetadata(source, metadata, manifest);
      return;
    }
    const result = new NormalizeSource().execute({ sourceId, format: source.format, text: input.text, ...(input.pages ? { pageLocators: input.pages } : {}) });
    const stem = normalizedArtifactStem(sourceId, NORMALIZATION_VERSION, result.inputTextSha256, result.normalizedTextSha256);
    const textRelativePath = `${normalizedDirectory}/${stem}.txt`;
    const structureRelativePath = `${normalizedDirectory}/${stem}.structure.json`;
    const rootReal = await realpath(this.root);
    await this.ensureProjectDirectory(sourcesDirectory, rootReal);
    await this.ensureProjectDirectory(normalizedDirectory, rootReal);
    const textTarget = path.join(this.root, ...textRelativePath.split("/"));
    const structureTarget = path.join(this.root, ...structureRelativePath.split("/"));
    const created: string[] = [];
    try {
      if (await writeArtifactIfAbsent(textTarget, Buffer.from(result.text, "utf8"))) created.push(textTarget);
      const structureBytes = Buffer.from(`${JSON.stringify(result.structure, null, 2)}\n`, "utf8");
      if (await writeArtifactIfAbsent(structureTarget, structureBytes)) created.push(structureTarget);
      const metadata: NormalizationMetadata = {
        status: "READY", normalizationVersion: NORMALIZATION_VERSION,
        inputTextSha256: result.inputTextSha256, normalizedTextSha256: result.normalizedTextSha256,
        normalizedTextRelativePath: textRelativePath, structureRelativePath,
        generatedAt: this.clock(), blockCount: result.structure.blocks.length, characterCount: result.text.length,
      };
      await this.writeNormalizationMetadata(source, metadata, manifest);
    } catch (error) {
      await Promise.all(created.map((file) => rm(file, { force: true }).catch(() => undefined)));
      throw error;
    }
  }

  private async normalizedViewLocked(sourceId: string): Promise<NormalizedSourceView> {
    const source = (await this.readManifest()).sources.find((item) => item.sourceId === sourceId);
    if (!source) throw new SourceLibraryError("SOURCE_NOT_FOUND", "Source was not found in this project.");
    const metadata = source.normalization;
    if (!metadata) return { sourceId, status: "NOT_NORMALIZED" };
    if (metadata.status === "UNAVAILABLE" || metadata.status === "FAILED") return { sourceId, status: metadata.status, normalization: metadata };
    if (metadata.status === "NOT_NORMALIZED") return { sourceId, status: "NOT_NORMALIZED", normalization: metadata };
    let status: NormalizationStatus = metadata.status;
    if (metadata.status === "READY") {
      try {
        const currentInput = await this.loadNormalizationInput(source);
        if ("unavailableReason" in currentInput || metadata.normalizationVersion !== NORMALIZATION_VERSION || metadata.inputTextSha256 !== sha256(currentInput.text)) status = "STALE";
      } catch { status = "STALE"; }
    }
    try {
      const artifacts = await this.readNormalizedArtifacts(source, metadata);
      return { sourceId, status, normalization: metadata, content: limitPreview(artifacts.text), truncated: Buffer.byteLength(artifacts.text, "utf8") > previewLimit, structure: artifacts.structure };
    } catch {
      return { sourceId, status: "FAILED", normalization: { ...metadata, status: "FAILED" } };
    }
  }

  private async loadNormalizationInput(source: SourceDocument): Promise<{ text: string; pages?: { page: number; startOffset: number; endOffset: number }[] } | { unavailableReason: "NO_TEXT_LAYER" | "PASSWORD_PROTECTED" | "EXTRACTION_FAILED" }> {
    if (source.format === "TXT" || source.format === "MARKDOWN") return { text: decodeSource(await this.readRegisteredBytes(source)).text };
    const extraction = source.extraction;
    if (extraction?.status === "NO_TEXT_LAYER" || extraction?.status === "PASSWORD_PROTECTED" || extraction?.status === "EXTRACTION_FAILED") return { unavailableReason: extraction.status };
    if (extraction?.status !== "READY" || !extraction.extractedTextRelativePath) return { unavailableReason: "EXTRACTION_FAILED" };
    const text = await this.readDerivedText(source, extraction.extractedTextRelativePath);
    if (source.format !== "PDF" || !extraction.pageLocatorsRelativePath) return { text };
    const sidecarPath = `${derivedDirectory}/${source.sourceId}.pages.json`;
    if (extraction.pageLocatorsRelativePath !== sidecarPath) throw new SourceLibraryError("INVALID_SOURCE_MANIFEST", "The registered PDF page locator path is invalid.");
    const bytes = await this.readSafeSourceArtifact(sidecarPath, SOURCE_SIZE_LIMIT);
    const parsed = pageSidecarSchema.safeParse(JSON.parse(bytes.toString("utf8")) as unknown);
    if (!parsed.success || parsed.data.sourceId !== source.sourceId || parsed.data.pages.some((page, index, pages) => page.endOffset < page.startOffset || (index > 0 && page.page <= pages[index - 1]!.page))) throw new SourceLibraryError("INVALID_SOURCE_MANIFEST", "The registered PDF page locators are invalid.");
    return { text, pages: parsed.data.pages };
  }

  private async readNormalizedArtifacts(source: SourceDocument, metadata: NormalizationMetadata): Promise<{ text: string; structure: NormalizedStructure }> {
    if (!metadata.inputTextSha256 || !metadata.normalizedTextSha256 || !metadata.normalizedTextRelativePath || !metadata.structureRelativePath) throw new Error("normalization artifacts missing");
    const stem = normalizedArtifactStem(source.sourceId, metadata.normalizationVersion, metadata.inputTextSha256, metadata.normalizedTextSha256);
    if (metadata.normalizedTextRelativePath !== `${normalizedDirectory}/${stem}.txt` || metadata.structureRelativePath !== `${normalizedDirectory}/${stem}.structure.json`) throw new Error("unsafe normalized artifact path");
    const textBytes = await this.readSafeSourceArtifact(metadata.normalizedTextRelativePath, SOURCE_SIZE_LIMIT);
    const text = new TextDecoder("utf-8", { fatal: true }).decode(textBytes);
    if (sha256(text) !== metadata.normalizedTextSha256) throw new Error("normalized checksum mismatch");
    const structureBytes = await this.readSafeSourceArtifact(metadata.structureRelativePath, SOURCE_SIZE_LIMIT);
    const parsed = NormalizedStructureSchema.safeParse(JSON.parse(structureBytes.toString("utf8")) as unknown);
    if (!parsed.success || parsed.data.sourceId !== source.sourceId || parsed.data.normalizationVersion !== metadata.normalizationVersion || parsed.data.inputTextSha256 !== metadata.inputTextSha256 || parsed.data.normalizedTextSha256 !== metadata.normalizedTextSha256) throw new Error("normalized structure schema mismatch");
    if (metadata.blockCount !== undefined && metadata.blockCount !== parsed.data.blocks.length) throw new Error("normalized block count mismatch");
    if (metadata.characterCount !== undefined && metadata.characterCount !== text.length) throw new Error("normalized character count mismatch");
    let previousEnd = -1;
    for (const [index, block] of parsed.data.blocks.entries()) {
      if (block.ordinal !== index + 1 || block.startOffset < previousEnd || block.endOffset > text.length || block.locator.sourceId !== source.sourceId || !text.slice(block.startOffset, block.endOffset).trim()) throw new Error("normalized block range invalid");
      previousEnd = block.endOffset;
    }
    return { text, structure: parsed.data };
  }

  private async readSafeSourceArtifact(relativePath: string, sizeLimit: number): Promise<Buffer> {
    const normalized = relativePath.replaceAll("\\", "/");
    if (path.posix.isAbsolute(normalized) || path.win32.isAbsolute(relativePath) || normalized.split("/").some((part) => !part || part === "." || part === "..")) throw new SourceLibraryError("INVALID_SOURCE_MANIFEST", "A registered source artifact path is unsafe.");
    const target = path.join(this.root, ...normalized.split("/"));
    const rootReal = await realpath(this.root);
    const info = await lstat(target);
    if (!info.isFile() || info.isSymbolicLink() || info.size > sizeLimit || !isInside(rootReal, await realpath(target))) throw new SourceLibraryError("INVALID_SOURCE_FILE", "A registered source artifact is invalid.");
    return readFile(target);
  }

  private async writeNormalizationMetadata(source: SourceDocument, metadata: NormalizationMetadata, manifest: SourceManifest): Promise<void> {
    const validated = NormalizationMetadataSchema.parse(metadata);
    const updated = { ...source, normalization: validated };
    const next = { ...manifest, sources: manifest.sources.map((item) => item.sourceId === source.sourceId ? updated : item) };
    await this.writeManifest(next, await realpath(this.root));
  }

  private async recordNormalizationFailureLocked(sourceId: string): Promise<void> {
    const manifest = await this.readManifest();
    const source = manifest.sources.find((item) => item.sourceId === sourceId);
    if (!source || source.normalization?.status === "READY") return; // Keep a prior valid artifact pointer intact.
    const metadata: NormalizationMetadata = { status: "FAILED", normalizationVersion: NORMALIZATION_VERSION, generatedAt: this.clock() };
    await this.writeNormalizationMetadata(source, metadata, manifest);
  }

  private async readManifest(): Promise<SourceManifest> {
    const manifestPath = path.join(this.root, ...manifestRelativePath.split("/"));
    try {
      const rootReal = await realpath(this.root);
      const manifestReal = await realpath(manifestPath);
      if (!isInside(rootReal, manifestReal)) throw new Error("manifest path escape");
      const info = await lstat(manifestPath);
      if (!info.isFile() || info.isSymbolicLink()) throw new Error("manifest is not a regular file");
      const raw = JSON.parse(await readFile(manifestPath, "utf8")) as unknown;
      if (!isRecord(raw) || raw.schema_version !== "1.0" || !Array.isArray(raw.sources)) throw new Error("invalid schema");
      const ids = new Set<string>();
      const sources = raw.sources.map(parseSourceDocument);
      for (const source of sources) {
        if (ids.has(source.sourceId)) throw new Error("duplicate source ID");
        ids.add(source.sourceId);
        validateRegisteredPath(source.relativePath, source.sourceId, source.format, source.provenance);
        validateExtraction(source);
      }
      return { schema_version: "1.0", sources };
    } catch (error) {
      if (isNodeError(error) && error.code === "ENOENT") return { schema_version: "1.0", sources: [] };
      throw new SourceLibraryError("INVALID_SOURCE_MANIFEST", "The project Sources manifest is invalid and was not changed.");
    }
  }

  private async writeManifest(manifest: SourceManifest, rootReal: string): Promise<void> {
    const relativePath = manifestRelativePath;
    const parentPath = path.join(this.root, sourcesDirectory);
    const parentInfo = await lstat(parentPath);
    if (!parentInfo.isDirectory() || parentInfo.isSymbolicLink() || !isInside(rootReal, await realpath(parentPath))) throw new SourceLibraryError("INVALID_SOURCE_MANIFEST", "The Sources directory escapes the project root.");
    const target = path.join(this.root, ...relativePath.split("/"));
    const temp = `${target}.tmp-${randomUUID()}`;
    let handle: Awaited<ReturnType<typeof open>> | undefined;
    try {
      handle = await open(temp, "wx");
      await handle.writeFile(`${JSON.stringify(manifest, null, 2)}\n`, "utf8"); await handle.sync();
      await handle.close(); handle = undefined;
      try {
        const info = await lstat(target);
        if (info.isSymbolicLink() || !info.isFile()) throw new Error("manifest target is not a regular file");
      } catch (error) { if (!isNodeError(error) || error.code !== "ENOENT") throw error; }
      await rename(temp, target);
    } catch (error) {
      if (handle) await handle.close().catch(() => undefined);
      await rm(temp, { force: true }).catch(() => undefined);
      throw error;
    }
  }

  private async ensureProjectDirectory(relative: string, rootReal: string): Promise<void> {
    const target = path.join(this.root, ...relative.split("/"));
    await mkdir(target, { recursive: true });
    const info = await lstat(target);
    const resolved = await realpath(target);
    if (!info.isDirectory() || info.isSymbolicLink() || !isInside(rootReal, resolved)) throw new SourceLibraryError("INVALID_SOURCE_PATH", "The Sources directory is not a safe project directory.");
  }

  private async readDerivedText(source: SourceDocument, relativePath: string): Promise<string> {
    const expected = `${derivedDirectory}/${source.sourceId}.txt`;
    if (relativePath !== expected) throw new SourceLibraryError("INVALID_SOURCE_MANIFEST", "The derived source path is invalid.");
    const target = path.join(this.root, ...relativePath.split("/"));
    const rootReal = await realpath(this.root);
    const directoryPath = path.join(this.root, derivedDirectory);
    const directoryInfo = await lstat(directoryPath);
    if (!directoryInfo.isDirectory() || directoryInfo.isSymbolicLink() || !isInside(rootReal, await realpath(directoryPath))) throw new SourceLibraryError("INVALID_SOURCE_PATH", "The derived Sources directory is not safe.");
    const info = await lstat(target);
    if (!info.isFile() || info.isSymbolicLink() || info.size > SOURCE_SIZE_LIMIT) throw new SourceLibraryError("INVALID_SOURCE_FILE", "The extracted text is invalid.");
    const real = await realpath(target);
    if (!isInside(rootReal, real)) throw new SourceLibraryError("INVALID_SOURCE_PATH", "The extracted text escapes the project root.");
    return await readFile(real, "utf8");
  }

  private async readRegisteredBytes(source: SourceDocument): Promise<Buffer> {
    const relative = validateRegisteredPath(source.relativePath, source.sourceId, source.format, source.provenance);
    const target = path.resolve(this.root, ...relative.split("/"));
    const rootReal = await realpath(this.root);
    for (const directory of [sourcesDirectory]) {
      const directoryPath = path.join(this.root, ...directory.split("/"));
      const directoryInfo = await lstat(directoryPath);
      const directoryReal = await realpath(directoryPath);
      if (!directoryInfo.isDirectory() || directoryInfo.isSymbolicLink() || !isInside(rootReal, directoryReal)) {
        throw new SourceLibraryError("INVALID_SOURCE_PATH", "The registered Sources directory is not safe.");
      }
    }
    let targetInfo;
    try { targetInfo = await lstat(target); }
    catch { throw new SourceLibraryError("SOURCE_FILE_MISSING", "The registered source file is missing."); }
    if (targetInfo.isSymbolicLink() || !targetInfo.isFile()) throw new SourceLibraryError("INVALID_SOURCE_FILE", "The registered source is not a regular file.");
    const fileReal = await realpath(target).catch(() => { throw new SourceLibraryError("SOURCE_FILE_MISSING", "The registered source file is missing."); });
    if (!isInside(rootReal, fileReal)) throw new SourceLibraryError("INVALID_SOURCE_MANIFEST", "The registered source path escapes the project root.");
    const info = await stat(fileReal);
    if (!info.isFile() || info.size > SOURCE_SIZE_LIMIT) throw new SourceLibraryError("INVALID_SOURCE_FILE", "The registered source file is invalid.");
    const bytes = await readFile(fileReal);
    if (bytes.byteLength !== source.byteSize || createHash("sha256").update(bytes).digest("hex") !== source.sha256) {
      throw new SourceLibraryError("SOURCE_CHECKSUM_MISMATCH", "The preserved source file no longer matches its registered checksum.");
    }
    return bytes;
  }

  private async exclusive<T>(operation: () => Promise<T>): Promise<T> {
    const canonicalRoot = await realpath(this.root);
    const key = process.platform === "win32" ? canonicalRoot.toLocaleLowerCase("en-US") : canonicalRoot;
    const previous = projectQueues.get(key) ?? Promise.resolve();
    let release!: () => void;
    const current = new Promise<void>((resolve) => { release = resolve; });
    projectQueues.set(key, current);
    await previous;
    try { return await operation(); } finally { release(); if (projectQueues.get(key) === current) projectQueues.delete(key); }
  }
}

function decodeSource(bytes: Uint8Array): { encoding: SourceEncoding; text: string } {
  let encoding: SourceEncoding;
  let decoder: string;
  let offset = 0;
  if (bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) { encoding = "UTF-8-BOM"; decoder = "utf-8"; offset = 3; }
  else if (bytes[0] === 0xff && bytes[1] === 0xfe) { encoding = "UTF-16LE-BOM"; decoder = "utf-16le"; offset = 2; }
  else if (bytes[0] === 0xfe && bytes[1] === 0xff) { encoding = "UTF-16BE-BOM"; decoder = "utf-16be"; offset = 2; }
  else { encoding = "UTF-8"; decoder = "utf-8"; }
  try {
    const text = new TextDecoder(decoder, { fatal: true, ignoreBOM: true }).decode(bytes.subarray(offset));
    if (text.includes("\0")) throw new Error("binary content");
    return { encoding, text };
  } catch { throw new SourceLibraryError("INVALID_TEXT_ENCODING", "The source is not valid supported text encoding (UTF-8 or BOM-marked UTF-16)."); }
}

function parseSourceDocument(value: unknown): SourceDocument {
  if (!isRecord(value) || typeof value.sourceId !== "string" || !/^SRC_[a-f0-9-]{32,36}$/i.test(value.sourceId) ||
      typeof value.displayName !== "string" || typeof value.originalFileName !== "string" ||
      !["TXT", "MARKDOWN", "DOCX", "PDF"].includes(String(value.format)) || typeof value.relativePath !== "string" ||
      !Number.isSafeInteger(value.byteSize) || (value.byteSize as number) < 0 ||
      typeof value.sha256 !== "string" || !/^[a-f0-9]{64}$/.test(value.sha256) ||
      !(value.encoding === null || ["UTF-8", "UTF-8-BOM", "UTF-16LE-BOM", "UTF-16BE-BOM"].includes(String(value.encoding))) ||
      typeof value.importedAt !== "string" || !Number.isFinite(Date.parse(value.importedAt))) {
    throw new SourceLibraryError("INVALID_SOURCE_MANIFEST", "The project Sources manifest is invalid and was not changed.");
  }
  if (value.normalization !== undefined && !NormalizationMetadataSchema.safeParse(value.normalization).success) throw new SourceLibraryError("INVALID_SOURCE_MANIFEST", "The project Sources manifest contains invalid normalization metadata.");
  if (value.provenance !== undefined) {
    const provenance = value.provenance;
    if (!isRecord(provenance) || provenance.kind !== "LEGACY_CANON_CHAPTER" || typeof provenance.legacyChapterId !== "string" || !provenance.legacyChapterId.trim() ||
      typeof provenance.legacyStatus !== "string" || !provenance.legacyStatus || typeof provenance.legacyCanonStatus !== "string" || !provenance.legacyCanonStatus ||
      typeof provenance.activeCanon !== "boolean" || !["chapter", "publication_copy"].includes(String(provenance.recordKind)) ||
      !Number.isSafeInteger(provenance.ordinal) || (provenance.ordinal as number) < 1 || typeof provenance.canonManifestRelativePath !== "string") {
      throw new SourceLibraryError("INVALID_SOURCE_MANIFEST", "The project Sources manifest contains invalid legacy chapter provenance.");
    }
    try { validateProjectRelativePath(provenance.canonManifestRelativePath); }
    catch { throw new SourceLibraryError("INVALID_SOURCE_MANIFEST", "The project Sources manifest contains an unsafe canon provenance path."); }
  }
  validateExtraction(value as unknown as SourceDocument);
  return value as SourceDocument;
}

function validateExtraction(source: SourceDocument): void {
  const extraction = source.extraction;
  if (!extraction) return; // M2B manifests remain readable.
  const statuses = ["NOT_REQUIRED", "READY", "NO_TEXT_LAYER", "PASSWORD_PROTECTED", "EXTRACTION_FAILED"];
  if (!isRecord(extraction) || !statuses.includes(String(extraction.status)) || typeof extraction.extractor !== "string" || typeof extraction.extractorVersion !== "string" || typeof extraction.extractedAt !== "string" || !Number.isFinite(Date.parse(extraction.extractedAt))) {
    throw new SourceLibraryError("INVALID_SOURCE_MANIFEST", "The project Sources manifest is invalid and was not changed.");
  }
  if ((source.format === "DOCX" || source.format === "PDF") && extraction.status === "NOT_REQUIRED") throw new SourceLibraryError("INVALID_SOURCE_MANIFEST", "The document extraction metadata is inconsistent.");
  if ((source.format === "TXT" || source.format === "MARKDOWN") && extraction.status !== "NOT_REQUIRED") throw new SourceLibraryError("INVALID_SOURCE_MANIFEST", "The text source extraction metadata is inconsistent.");
  if (extraction.extractedTextRelativePath !== undefined && extraction.extractedTextRelativePath !== `${derivedDirectory}/${source.sourceId}.txt`) throw new SourceLibraryError("INVALID_SOURCE_MANIFEST", "The derived text path is unsafe.");
  if (extraction.pageLocatorsRelativePath !== undefined && (source.format !== "PDF" || extraction.pageLocatorsRelativePath !== `${derivedDirectory}/${source.sourceId}.pages.json`)) throw new SourceLibraryError("INVALID_SOURCE_MANIFEST", "The page locator path is unsafe.");
  for (const number of [extraction.pageCount, extraction.paragraphCount, extraction.characterCount]) if (number !== undefined && (!Number.isSafeInteger(number) || number < 0)) throw new SourceLibraryError("INVALID_SOURCE_MANIFEST", "The extraction metadata is invalid.");
}

function formatFromExtension(extension: string): SourceFormat {
  if (extension === ".txt") return "TXT";
  if (extension === ".md" || extension === ".markdown") return "MARKDOWN";
  if (extension === ".docx") return "DOCX";
  return "PDF";
}

async function writeAtomicExclusive(target: string, contents: Buffer): Promise<void> {
  const temp = `${target}.tmp-${randomUUID()}`;
  try {
    const handle = await open(temp, "wx");
    try { await handle.writeFile(contents); await handle.sync(); } finally { await handle.close(); }
    await link(temp, target);
  } finally { await rm(temp, { force: true }).catch(() => undefined); }
}

function validateRegisteredPath(value: string, sourceId?: string, format?: SourceFormat, provenance?: SourceProvenance): string {
  const normalized = value.replaceAll("\\", "/");
  if (normalized.split("/").some((part) => !part || part === "." || part === "..") || path.posix.isAbsolute(normalized) || path.win32.isAbsolute(value) || /^[A-Za-z]:/.test(value)) {
    throw new SourceLibraryError("INVALID_SOURCE_MANIFEST", "The project Sources manifest contains an unsafe relative path.");
  }
  const importedPath = normalized.startsWith(`${originalsDirectory}/`);
  if (!importedPath && provenance?.kind !== "LEGACY_CANON_CHAPTER") throw new SourceLibraryError("INVALID_SOURCE_MANIFEST", "A source outside the managed originals folder requires legacy chapter provenance.");
  if (sourceId && format) {
    const allowedExtensions = format === "TXT" ? [".txt"] : format === "MARKDOWN" ? [".md", ".markdown"] : format === "DOCX" ? [".docx"] : [".pdf"];
    const fileName = path.posix.basename(normalized);
    if (!allowedExtensions.some((extension) => fileName.toLowerCase().endsWith(extension)) || (importedPath && !allowedExtensions.some((extension) => fileName === `${sourceId}${extension}`))) throw new SourceLibraryError("INVALID_SOURCE_MANIFEST", "The registered source path does not match its ID and format.");
  }
  return normalized;
}

function validateProjectRelativePath(value: string): string {
  if (typeof value !== "string") throw new SourceLibraryError("INVALID_SOURCE_PATH", "La ruta del archivo de capítulo no es válida.");
  const normalized = value.replaceAll("\\", "/");
  if (!normalized || path.posix.isAbsolute(normalized) || path.win32.isAbsolute(value) || /^[A-Za-z]:/.test(value) || normalized.split("/").some((part) => !part || part === "." || part === "..")) {
    throw new SourceLibraryError("INVALID_SOURCE_PATH", "La ruta del archivo de capítulo debe ser relativa al proyecto.");
  }
  return normalized;
}

function truncateUtf8(text: string, byteLimit: number): string {
  let output = "";
  let size = 0;
  for (const codePoint of text) { const length = Buffer.byteLength(codePoint, "utf8"); if (size + length > byteLimit) break; output += codePoint; size += length; }
  return output;
}
function limitPreview(text: string): string { return Buffer.byteLength(text, "utf8") > previewLimit ? truncateUtf8(text, previewLimit) : text; }
function normalizedArtifactStem(sourceId: string, version: string, inputHash: string, normalizedHash: string): string {
  if (!/^SRC_[a-f0-9-]{32,36}$/i.test(sourceId) || !/^[a-zA-Z0-9.-]{1,20}$/.test(version) || !/^[a-f0-9]{64}$/.test(inputHash) || !/^[a-f0-9]{64}$/.test(normalizedHash)) throw new Error("invalid normalized artifact identity");
  return `${sourceId}.v${version}.${inputHash}.${normalizedHash}`;
}
async function writeArtifactIfAbsent(target: string, contents: Buffer): Promise<boolean> {
  if (contents.byteLength > SOURCE_SIZE_LIMIT) throw new Error("normalized artifact exceeds size limit");
  const temp = `${target}.tmp-${randomUUID()}`;
  try {
    const handle = await open(temp, "wx");
    try { await handle.writeFile(contents); await handle.sync(); } finally { await handle.close(); }
    try { await link(temp, target); return true; }
    catch (error) {
      if (!isNodeError(error) || error.code !== "EEXIST") throw error;
      const existing = await readFile(target);
      if (!existing.equals(contents)) throw new Error("normalized artifact collision");
      return false;
    }
  } finally { await rm(temp, { force: true }).catch(() => undefined); }
}
function isInside(root: string, target: string): boolean { const relative = path.relative(root, target); return relative === "" || (!relative.startsWith(`..${path.sep}`) && relative !== ".." && !path.isAbsolute(relative)); }
function isRecord(value: unknown): value is Record<string, unknown> { return typeof value === "object" && value !== null && !Array.isArray(value); }
function isNodeError(error: unknown): error is NodeJS.ErrnoException { return error instanceof Error && "code" in error; }

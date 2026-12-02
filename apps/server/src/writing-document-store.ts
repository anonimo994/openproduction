import { createHash, randomUUID } from "node:crypto";
import path from "node:path";
import { strFromU8, strToU8, unzipSync } from "fflate";
import { LocalProjectStorage } from "../../../packages/core/src/infrastructure/storage/local-project-storage.js";
import { toRelativeProjectPath } from "../../../packages/core/src/domain/model.js";

export const WRITING_DOCX_MIME = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
export const MAX_WRITING_DOCX_BYTES = 15 * 1024 * 1024;
const root = ".studio/writing/documents";
const idPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export type WritingDocument = {
  id: string;
  name: string;
  size: number;
  modifiedAt: number;
  etag: string;
  createdAt: string;
};

export type WritingDocumentVersion = {
  revision: number;
  revisionId: string;
  etag: string;
  size: number;
  savedAt: string;
  reason: "CREATE" | "SAVE" | "RESTORE";
  restoredFromRevision?: number;
};

type Manifest = WritingDocument & { schemaVersion: 1; versions?: WritingDocumentVersion[]; currentRevision?: number };
const documentLocks = new Map<string, Promise<void>>();

export class WritingDocumentStoreError extends Error {
  constructor(readonly statusCode: number, readonly code: string, message: string) { super(message); }
}

/** Durable, project-scoped DOCX storage. Immutable content revisions keep failed writes from replacing the current version. */
export class WritingDocumentStore {
  private readonly storage: LocalProjectStorage;
  private readonly projectRoot: string;
  constructor(projectRoot: string) { this.projectRoot = path.resolve(projectRoot); this.storage = new LocalProjectStorage(projectRoot); }

  async list(): Promise<WritingDocument[]> {
    const base = toRelativeProjectPath(root);
    if (!(await this.storage.exists(base))) return [];
    const rows: WritingDocument[] = [];
    for (const entry of await this.storage.list(base)) {
      const id = entry.split("/").at(-1) ?? "";
      if (!idPattern.test(id)) continue;
      rows.push(this.publicManifest(await this.readManifest(id)));
    }
    return rows.sort((a, b) => b.modifiedAt - a.modifiedAt || a.name.localeCompare(b.name));
  }

  async open(id: string): Promise<{ document: WritingDocument; bytes: Uint8Array }> {
    const manifest = await this.readManifest(id);
    const bytes = await this.readVerifiedContent(id, manifest.etag);
    return { document: this.publicManifest(manifest), bytes };
  }

  async create(name: string, bytes: Uint8Array): Promise<WritingDocument> {
    validateName(name); validateDocx(bytes);
    const id = randomUUID();
    const now = new Date().toISOString();
    const etag = sha256(bytes);
    await this.storage.writeBytesAtomic(toRelativeProjectPath(`${root}/${id}/${etag}.docx`), bytes);
    const manifest: Manifest = { schemaVersion: 1, id, name: ensureDocxName(name), size: bytes.byteLength, modifiedAt: Date.now(), etag, createdAt: now, currentRevision: 1, versions: [this.newVersion(1, etag, bytes.byteLength, now, "CREATE")] };
    await this.storage.writeTextAtomic(this.manifestPath(id), `${JSON.stringify(manifest, null, 2)}\n`);
    return this.publicManifest(manifest);
  }

  async save(id: string, bytes: Uint8Array, expectedEtag: string): Promise<WritingDocument> {
    return this.withDocumentLock(id, async () => {
    validateId(id); validateDocx(bytes);
    const current = await this.readManifest(id);
    if (!/^[a-f0-9]{64}$/i.test(expectedEtag)) throw new WritingDocumentStoreError(428, "DOCUMENT_PRECONDITION_REQUIRED", "A valid strong If-Match document ETag is required");
    if (expectedEtag !== current.etag) throw new WritingDocumentStoreError(409, "DOCUMENT_SAVE_CONFLICT", "The document changed since it was opened; reload before saving");
    const etag = sha256(bytes);
    const currentBytes = await this.readVerifiedContent(id, current.etag);
    if (etag === current.etag || sameDocxContent(currentBytes, bytes)) return this.publicManifest(current);
    const versions = this.knownVersions(current);
    await this.storage.writeBytesAtomic(toRelativeProjectPath(`${root}/${id}/${etag}.docx`), bytes);
    const savedAt = new Date().toISOString();
    const revision = (current.currentRevision ?? versions.at(-1)?.revision ?? 0) + 1;
    versions.push(this.newVersion(revision, etag, bytes.byteLength, savedAt, "SAVE"));
    const next: Manifest = { ...current, etag, size: bytes.byteLength, modifiedAt: Date.now(), currentRevision: revision, versions };
    await this.storage.writeTextAtomic(this.manifestPath(id), `${JSON.stringify(next, null, 2)}\n`);
    return this.publicManifest(next);
    });
  }

  async listVersions(id: string): Promise<{ currentRevision: number; currentEtag: string; versions: WritingDocumentVersion[] }> {
    const manifest = await this.readManifest(id);
    const versions = this.knownVersions(manifest);
    for (const version of versions) await this.readVerifiedContent(id, version.etag);
    const currentRevision = manifest.currentRevision ?? versions.at(-1)?.revision ?? 1;
    return { currentRevision, currentEtag: manifest.etag, versions: versions.sort((a, b) => b.revision - a.revision) };
  }

  async openVersion(id: string, revision: number): Promise<{ document: WritingDocument; version: WritingDocumentVersion; bytes: Uint8Array }> {
    const manifest = await this.readManifest(id);
    const version = this.knownVersions(manifest).find((item) => item.revision === revision);
    if (!version) throw new WritingDocumentStoreError(404, "DOCUMENT_VERSION_NOT_FOUND", "Writing document version was not found");
    const bytes = await this.readVerifiedContent(id, version.etag);
    return { document: this.publicManifest(manifest), version, bytes };
  }

  async restoreVersion(id: string, revision: number, expectedEtag: string): Promise<WritingDocument> {
    return this.withDocumentLock(id, async () => {
    validateId(id);
    const current = await this.readManifest(id);
    if (!/^[a-f0-9]{64}$/i.test(expectedEtag)) throw new WritingDocumentStoreError(428, "DOCUMENT_PRECONDITION_REQUIRED", "A valid strong If-Match document ETag is required");
    if (expectedEtag !== current.etag) throw new WritingDocumentStoreError(409, "DOCUMENT_SAVE_CONFLICT", "The document changed since the version was selected; reload before restoring");
    const target = this.knownVersions(current).find((item) => item.revision === revision);
    if (!target) throw new WritingDocumentStoreError(404, "DOCUMENT_VERSION_NOT_FOUND", "Writing document version was not found");
    const bytes = await this.readVerifiedContent(id, target.etag);
    const versions = this.knownVersions(current);
    const nextRevision = (current.currentRevision ?? versions.at(-1)?.revision ?? 0) + 1;
    const savedAt = new Date().toISOString();
    // Content is already immutable and content-addressed; only the manifest pointer and event are new.
    const next: Manifest = { ...current, etag: target.etag, size: bytes.byteLength, modifiedAt: Date.now(), currentRevision: nextRevision, versions: [...versions, this.newVersion(nextRevision, target.etag, bytes.byteLength, savedAt, "RESTORE", revision)] };
    await this.storage.writeTextAtomic(this.manifestPath(id), `${JSON.stringify(next, null, 2)}\n`);
    return this.publicManifest(next);
    });
  }

  async rename(id: string, name: string): Promise<WritingDocument> {
    validateId(id); validateName(name);
    const current = await this.readManifest(id);
    const next: Manifest = { ...current, name: ensureDocxName(name), modifiedAt: Date.now() };
    await this.storage.writeTextAtomic(this.manifestPath(id), `${JSON.stringify(next, null, 2)}\n`);
    return this.publicManifest(next);
  }

  private manifestPath(id: string) { return toRelativeProjectPath(`${root}/${id}/document.json`); }
  private knownVersions(manifest: Manifest): WritingDocumentVersion[] {
    if (manifest.currentRevision !== undefined && (!Number.isSafeInteger(manifest.currentRevision) || manifest.currentRevision < 1)) throw new WritingDocumentStoreError(409, "DOCUMENT_HISTORY_CORRUPT", "The current document revision is invalid");
    if (manifest.versions !== undefined) {
      if (!Array.isArray(manifest.versions) || manifest.versions.some((version) => !isWritingDocumentVersion(version))) throw new WritingDocumentStoreError(409, "DOCUMENT_HISTORY_CORRUPT", "The document revision history is invalid");
      const revisions = new Set(manifest.versions.map((version) => version.revision));
      const revisionIds = new Set(manifest.versions.map((version) => version.revisionId));
      if (revisions.size !== manifest.versions.length || revisionIds.size !== manifest.versions.length) throw new WritingDocumentStoreError(409, "DOCUMENT_HISTORY_CORRUPT", "The document revision history contains duplicate entries");
      if (manifest.versions.length) {
        const currentRevision = manifest.currentRevision;
        const current = currentRevision === undefined ? undefined : manifest.versions.find((version) => version.revision === currentRevision);
        if (currentRevision !== undefined && (!current || current.etag !== manifest.etag)) throw new WritingDocumentStoreError(409, "DOCUMENT_HISTORY_CORRUPT", "The current document revision does not match its manifest");
      }
      if (manifest.versions.length) return manifest.versions.map((version) => ({ ...version }));
    }
    // Legacy manifests safely identify only their current hash and timestamp. Never infer older revisions from orphaned files.
    return [{ revision: 1, revisionId: `legacy-${manifest.id}-${manifest.etag}`, etag: manifest.etag, size: manifest.size, savedAt: new Date(manifest.modifiedAt).toISOString(), reason: "SAVE" }];
  }
  private newVersion(revision: number, etag: string, size: number, savedAt: string, reason: WritingDocumentVersion["reason"], restoredFromRevision?: number): WritingDocumentVersion {
    return { revision, revisionId: randomUUID(), etag, size, savedAt, reason, ...(restoredFromRevision === undefined ? {} : { restoredFromRevision }) };
  }
  private async readVerifiedContent(id: string, etag: string): Promise<Uint8Array> {
    try {
      const bytes = await this.storage.readBytes(toRelativeProjectPath(`${root}/${id}/${etag}.docx`));
      if (sha256(bytes) !== etag) throw new WritingDocumentStoreError(409, "DOCUMENT_REVISION_INTEGRITY_ERROR", "A stored DOCX revision failed its integrity check");
      return bytes;
    } catch (error) {
      if (error instanceof WritingDocumentStoreError) throw error;
      throw new WritingDocumentStoreError(409, "DOCUMENT_REVISION_INTEGRITY_ERROR", "A stored DOCX revision is unavailable");
    }
  }
  private async readManifest(id: string): Promise<Manifest> {
    validateId(id);
    try {
      const value = JSON.parse(await this.storage.readText(this.manifestPath(id))) as Partial<Manifest>;
      if (value.schemaVersion !== 1 || value.id !== id || typeof value.name !== "string" || typeof value.etag !== "string" || !/^[a-f0-9]{64}$/.test(value.etag) || typeof value.size !== "number" || typeof value.modifiedAt !== "number" || typeof value.createdAt !== "string") throw new Error("invalid");
      return value as Manifest;
    } catch (error) {
      if (error instanceof WritingDocumentStoreError) throw error;
      throw new WritingDocumentStoreError(404, "DOCUMENT_NOT_FOUND", "Writing document was not found or its manifest is invalid");
    }
  }
  private publicManifest(manifest: Manifest): WritingDocument {
    const { id, name, size, modifiedAt, etag, createdAt } = manifest;
    return { id, name, size, modifiedAt, etag, createdAt };
  }
  private async withDocumentLock<T>(id: string, action: () => Promise<T>): Promise<T> {
    const key = `${this.projectRoot}\0${id}`;
    const previous = documentLocks.get(key) ?? Promise.resolve();
    let release!: () => void;
    const current = new Promise<void>((resolve) => { release = resolve; });
    documentLocks.set(key, current);
    await previous;
    try { return await action(); }
    finally { release(); if (documentLocks.get(key) === current) documentLocks.delete(key); }
  }
}

function isWritingDocumentVersion(value: unknown): value is WritingDocumentVersion {
  if (!value || typeof value !== "object") return false;
  const item = value as Partial<WritingDocumentVersion>;
  return Number.isSafeInteger(item.revision) && (item.revision ?? 0) > 0 && typeof item.revisionId === "string" && item.revisionId.length > 0 && typeof item.etag === "string" && /^[a-f0-9]{64}$/.test(item.etag) && Number.isSafeInteger(item.size) && (item.size ?? -1) >= 0 && typeof item.savedAt === "string" && !Number.isNaN(Date.parse(item.savedAt)) && ["CREATE", "SAVE", "RESTORE"].includes(String(item.reason)) && (item.restoredFromRevision === undefined || (Number.isSafeInteger(item.restoredFromRevision) && item.restoredFromRevision > 0));
}

/** Casual Docs refreshes only docProps/core.xml's modified timestamp during no-op autosaves. */
function sameDocxContent(left: Uint8Array, right: Uint8Array): boolean {
  const fingerprint = (bytes: Uint8Array) => {
    try {
      const entries = unzipSync(bytes);
      const digest = createHash("sha256");
      for (const name of Object.keys(entries).sort()) {
        if (name.endsWith("/")) continue;
        let content = entries[name]!;
        if (name === "docProps/core.xml") {
          const xml = strFromU8(content);
          content = strToU8(xml.replace(/(<dcterms:modified\b[^>]*>)[\s\S]*?(<\/dcterms:modified>)/g, "$1$2"));
        }
        digest.update(name, "utf8");
        digest.update("\0");
        digest.update(String(content.byteLength), "utf8");
        digest.update("\0");
        digest.update(content);
      }
      return digest.digest("hex");
    } catch {
      // Malformed packages must not be treated as equivalent; retain the byte-level check.
      return sha256(bytes);
    }
  };
  return fingerprint(left) === fingerprint(right);
}

export function validateWritingDocx(bytes: Uint8Array): void { validateDocx(bytes); }

function validateId(id: string): void {
  if (!idPattern.test(id)) throw new WritingDocumentStoreError(400, "INVALID_DOCUMENT_ID", "Document ID must be a UUID");
}
function validateName(name: string): void {
  if (typeof name !== "string" || !name.trim() || name.trim().length > 120 || /[\\/\0-\x1f\x7f]/.test(name)) throw new WritingDocumentStoreError(400, "INVALID_DOCUMENT_NAME", "Document name must be a short filename without path separators");
}
function ensureDocxName(name: string): string { return /\.docx$/i.test(name.trim()) ? name.trim() : `${name.trim()}.docx`; }
function validateDocx(bytes: Uint8Array): void {
  if (!(bytes instanceof Uint8Array) || bytes.byteLength < 4 || bytes.byteLength > MAX_WRITING_DOCX_BYTES) throw new WritingDocumentStoreError(400, "INVALID_DOCX", "DOCX must be a non-empty file smaller than 15 MB");
  if (bytes[0] !== 0x50 || bytes[1] !== 0x4b || !([0x03, 0x05, 0x07].includes(bytes[2]!) && [0x04, 0x06, 0x08].includes(bytes[3]!))) throw new WritingDocumentStoreError(400, "INVALID_DOCX", "File is not a ZIP/Open XML DOCX package");
}
function sha256(bytes: Uint8Array): string { return createHash("sha256").update(bytes).digest("hex"); }

import { strFromU8, unzipSync } from "fflate";

const DATABASE_NAME = "casual-docs";
const STORE_NAME = "autosave";
const RECORD_KEY = "current";
const DOCX_MIME = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";

export interface LocalRecoveryBackup {
  bytes: ArrayBuffer;
  suggestedName: string;
  savedAt: number;
}

/**
 * Reads the Casual Docs 1.4.2 recovery entry without creating/upgrading a DB,
 * opening a write transaction, or changing the entry. This is an opt-in rescue
 * path for the SDK's global, un-attributed snapshot; it does not restore it.
 */
export async function readLocalRecoveryBackup(factory: IDBFactory | undefined = globalThis.indexedDB): Promise<LocalRecoveryBackup | null> {
  if (!factory || typeof factory.databases !== "function") {
    throw new Error("Este navegador no permite comprobar de forma segura si el almacén de recuperación ya existe.");
  }

  const databaseInfo = (await factory.databases()).find((database) => database.name === DATABASE_NAME);
  if (!databaseInfo || !databaseInfo.version) return null;

  const database = await openExistingDatabase(factory, databaseInfo.version);
  try {
    if (!database.objectStoreNames.contains(STORE_NAME)) return null;
    const record = await readRecord(database);
    if (record == null) return null;
    return validateRecord(record);
  } finally {
    database.close();
  }
}

function openExistingDatabase(factory: IDBFactory, version: number): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = factory.open(DATABASE_NAME, version);
    let upgradeAttempted = false;
    request.onupgradeneeded = () => {
      upgradeAttempted = true;
      request.transaction?.abort();
    };
    request.onerror = () => reject(new Error("No se pudo abrir el almacén existente en modo de lectura."));
    request.onblocked = () => reject(new Error("El almacén de recuperación está ocupado; no se modificó."));
    request.onsuccess = () => {
      if (upgradeAttempted) {
        request.result.close();
        reject(new Error("El almacén cambió mientras se consultaba; se canceló la lectura."));
        return;
      }
      resolve(request.result);
    };
  });
}

function readRecord(database: IDBDatabase): Promise<unknown> {
  return new Promise((resolve, reject) => {
    let result: unknown;
    let request: IDBRequest;
    let transaction: IDBTransaction;
    try {
      transaction = database.transaction(STORE_NAME, "readonly");
      request = transaction.objectStore(STORE_NAME).get(RECORD_KEY);
    } catch {
      reject(new Error("No se pudo iniciar una transacción de solo lectura."));
      return;
    }
    request.onsuccess = () => { result = request.result; };
    request.onerror = () => reject(new Error("No se pudo leer el registro local de recuperación."));
    transaction.oncomplete = () => resolve(result);
    transaction.onerror = () => reject(new Error("La transacción de lectura del borrador falló."));
    transaction.onabort = () => reject(new Error("La lectura del borrador fue cancelada."));
  });
}

function validateRecord(value: unknown): LocalRecoveryBackup {
  if (!value || typeof value !== "object") throw new Error("El registro de recuperación tiene un formato no reconocido; no se exportó.");
  const record = value as { buffer?: unknown; name?: unknown; savedAt?: unknown };
  const bytes = toArrayBuffer(record.buffer);
  if (!bytes || bytes.byteLength < 22 || typeof record.name !== "string" || typeof record.savedAt !== "number" || !Number.isFinite(record.savedAt)) {
    throw new Error("El borrador no contiene bytes y metadatos verificables; no se exportó.");
  }

  try {
    const entries = unzipSync(new Uint8Array(bytes));
    const contentTypes = entries["[Content_Types].xml"];
    const packageRelationships = entries["_rels/.rels"];
    const document = entries["word/document.xml"];
    if (!contentTypes || !packageRelationships || !document) throw new Error("Missing required OOXML parts");
    const parseXml = (part: Uint8Array) => new DOMParser().parseFromString(strFromU8(part), "application/xml");
    const contentTypesXml = parseXml(contentTypes);
    const relationshipsXml = parseXml(packageRelationships);
    const documentXml = parseXml(document);
    const parserErrors = [contentTypesXml, relationshipsXml, documentXml].some((xml) => xml.getElementsByTagName("parsererror").length > 0);
    const mainDocumentOverride = [...contentTypesXml.getElementsByTagNameNS("http://schemas.openxmlformats.org/package/2006/content-types", "Override")]
      .some((node) => node.getAttribute("PartName") === "/word/document.xml" && node.getAttribute("ContentType") === "application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml");
    const officeDocumentRelationship = [...relationshipsXml.getElementsByTagNameNS("http://schemas.openxmlformats.org/package/2006/relationships", "Relationship")]
      .some((node) => node.getAttribute("Type") === "http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" && node.getAttribute("Target") === "word/document.xml");
    const hasDocumentBody = documentXml.getElementsByTagNameNS("http://schemas.openxmlformats.org/wordprocessingml/2006/main", "body").length > 0;
    if (parserErrors || contentTypesXml.documentElement.localName !== "Types" || relationshipsXml.documentElement.localName !== "Relationships" || documentXml.documentElement.localName !== "document" || !mainDocumentOverride || !officeDocumentRelationship || !hasDocumentBody) {
      throw new Error("Invalid OOXML package");
    }
  } catch {
    throw new Error("Los bytes recuperables no forman un DOCX/OOXML estructuralmente válido; no se generó un archivo con extensión DOCX.");
  }

  return { bytes, suggestedName: safeBackupName(record.name, record.savedAt), savedAt: record.savedAt };
}

function toArrayBuffer(value: unknown): ArrayBuffer | null {
  if (value instanceof ArrayBuffer) return value.slice(0);
  if (ArrayBuffer.isView(value)) return value.buffer.slice(value.byteOffset, value.byteOffset + value.byteLength) as ArrayBuffer;
  return null;
}

function safeBackupName(name: string, savedAt: number): string {
  const parsed = new Date(savedAt);
  const stamp = Number.isNaN(parsed.getTime()) ? "fecha-desconocida" : parsed.toISOString().replace(/[:.]/g, "-");
  const stem = name.replace(/\.docx$/i, "").replace(/[<>:"/\\|?*\u0000-\u001f]/g, "-").replace(/[. ]+$/g, "").trim().slice(0, 80);
  return `Borrador-local-${stem || "sin-titulo"}-${stamp}.docx`;
}

export function downloadLocalRecoveryBackup(backup: LocalRecoveryBackup, fileName = backup.suggestedName): void {
  const blob = new Blob([backup.bytes], { type: DOCX_MIME });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = fileName;
  anchor.click();
  setTimeout(() => URL.revokeObjectURL(url), 0);
}

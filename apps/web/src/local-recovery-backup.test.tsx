// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { createBlankWritingDocx } from "./writing-docx-template.js";
import { readLocalRecoveryBackup } from "./local-recovery-backup.js";

function fakeFactory(record: unknown, options: { database?: boolean; store?: boolean } = {}) {
  const modes: string[] = [];
  const keys: IDBValidKey[] = [];
  const close = vi.fn();
  const database = {
    objectStoreNames: { contains: (name: string) => options.store !== false && name === "autosave" },
    close,
    transaction: (_store: string, mode: IDBTransactionMode) => {
      modes.push(mode);
      const transaction = {
        oncomplete: null as (() => void) | null,
        onerror: null as ((event: Event) => void) | null,
        onabort: null as ((event: Event) => void) | null,
      };
      return {
        set oncomplete(callback: (() => void) | null) { transaction.oncomplete = callback; },
        get oncomplete() { return transaction.oncomplete; },
        set onerror(callback: ((event: Event) => void) | null) { transaction.onerror = callback; },
        set onabort(callback: ((event: Event) => void) | null) { transaction.onabort = callback; },
        objectStore: () => ({ get: (key: IDBValidKey) => {
          keys.push(key);
          const request = { result: undefined as unknown, onsuccess: null as (() => void) | null, onerror: null as ((event: Event) => void) | null };
          queueMicrotask(() => { request.result = record; request.onsuccess?.(); transaction.oncomplete?.(); });
          return request;
        } }),
      };
    },
  } as unknown as IDBDatabase;

  const factory = {
    databases: vi.fn(async () => options.database === false ? [] : [{ name: "casual-docs", version: 3 }]),
    open: vi.fn(() => {
      const request: { result?: IDBDatabase; onsuccess?: (() => void) | null; onerror?: (() => void) | null; onblocked?: (() => void) | null; onupgradeneeded?: (() => void) | null } = {};
      setTimeout(() => { request.result = database; request.onsuccess?.(); }, 0);
      return request as unknown as IDBOpenDBRequest;
    }),
  } as unknown as IDBFactory;
  return { factory, modes, keys, close };
}

afterEach(() => vi.restoreAllMocks());

describe("local Casual Docs recovery backup", () => {
  it("reads an existing global recovery record read-only and preserves exact DOCX bytes", async () => {
    const sourceBytes = createBlankWritingDocx();
    const record = { name: "Untitled", buffer: sourceBytes, savedAt: 1_798_000_000_000 };
    const { factory, modes, keys, close } = fakeFactory(record);
    const result = await readLocalRecoveryBackup(factory);

    expect(modes).toEqual(["readonly"]);
    expect(keys).toEqual(["current"]);
    expect(close).toHaveBeenCalledOnce();
    expect(result).not.toBeNull();
    expect(new Uint8Array(result!.bytes)).toEqual(new Uint8Array(sourceBytes));
    expect(record).toEqual({ name: "Untitled", buffer: sourceBytes, savedAt: 1_798_000_000_000 });
    expect(result!.suggestedName).toMatch(/^Borrador-local-Untitled-.*\.docx$/);
  });

  it("does not open a database that does not already exist", async () => {
    const { factory } = fakeFactory(null, { database: false });
    expect(await readLocalRecoveryBackup(factory)).toBeNull();
    expect(factory.open).not.toHaveBeenCalled();
  });

  it("does not create or upgrade the database when its store is missing", async () => {
    const { factory } = fakeFactory(null, { store: false });
    expect(await readLocalRecoveryBackup(factory)).toBeNull();
  });

  it("refuses malformed records and non-DOCX bytes", async () => {
    const malformed = fakeFactory({ name: "Untitled", buffer: new Uint8Array(30).buffer, savedAt: Date.now() });
    await expect(readLocalRecoveryBackup(malformed.factory)).rejects.toThrow(/no forman un DOCX/);

    const missingBytes = fakeFactory({ name: "Untitled", savedAt: Date.now() });
    await expect(readLocalRecoveryBackup(missingBytes.factory)).rejects.toThrow(/bytes y metadatos verificables/);
  });

  it("fails closed when non-mutating database enumeration is unavailable", async () => {
    const unsupported = {} as IDBFactory;
    await expect(readLocalRecoveryBackup(unsupported)).rejects.toThrow(/no permite comprobar/);
  });
});

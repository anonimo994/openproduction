import { describe, expect, it } from "vitest";
import { discardProductionDraft, draftStorageKey, readProductionDraft, writeProductionDraft, type ProductionDraft } from "../apps/web/src/design-lab/draft-store.js";

const config = { providerId: "evolink" as const, modelId: "model-a", duration: 4, quality: "720p", aspectRatio: "9:16" as const, generateAudio: false };
const makeDraft = (projectId: string): Omit<ProductionDraft, "schemaVersion" | "updatedAt"> => ({ projectId, selectedAssetId: "asset-a", referenceAssetIds: ["asset-b"], prompt: "Movimiento", config });

describe("Production V3 local draft storage", () => {
  it("round-trips a versioned draft with stable project identity and timestamp", () => {
    const storage = new Map<string, string>();
    const saved = writeProductionDraft({ setItem: (key, value) => storage.set(key, value) }, makeDraft("stable-project-id"), new Date("2026-10-18T12:00:00.000Z"));
    expect(saved.schemaVersion).toBe(1);
    expect(saved.updatedAt).toBe("2026-10-18T12:00:00.000Z");
    expect(readProductionDraft({ getItem: key => storage.get(key) ?? null }, "stable-project-id")).toEqual(saved);
    expect(draftStorageKey("stable-project-id")).not.toBe(draftStorageKey("another-project-id"));
    expect(readProductionDraft({ getItem: key => storage.get(key) ?? null }, "another-project-id")).toBeNull();
  });

  it("rejects malformed drafts, mismatched project IDs, and unknown schema versions", () => {
    const values = new Map<string, string>();
    const key = draftStorageKey("p1");
    values.set(key, JSON.stringify({ ...makeDraft("p2"), schemaVersion: 1, updatedAt: new Date().toISOString() }));
    expect(readProductionDraft({ getItem: k => values.get(k) ?? null }, "p1")).toBeNull();
    values.set(key, JSON.stringify({ ...makeDraft("p1"), schemaVersion: 77, updatedAt: new Date().toISOString() }));
    expect(readProductionDraft({ getItem: k => values.get(k) ?? null }, "p1")).toBeNull();
    values.set(key, "{");
    expect(readProductionDraft({ getItem: k => values.get(k) ?? null }, "p1")).toBeNull();
  });

  it("discards only the requested project's local key", () => {
    const values = new Map<string, string>();
    writeProductionDraft({ setItem: (key, value) => values.set(key, value) }, makeDraft("p1"));
    writeProductionDraft({ setItem: (key, value) => values.set(key, value) }, makeDraft("p2"));
    discardProductionDraft({ removeItem: key => values.delete(key) }, "p1");
    expect(values.has(draftStorageKey("p1"))).toBe(false);
    expect(values.has(draftStorageKey("p2"))).toBe(true);
  });

  it("propagates storage failures so the UI can block silent loss", () => {
    expect(() => writeProductionDraft({ setItem: () => { throw new Error("quota"); } }, makeDraft("p1"))).toThrow("quota");
    expect(() => readProductionDraft({ getItem: () => { throw new Error("blocked"); } }, "p1")).toThrow("blocked");
  });
});

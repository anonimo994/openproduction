export const DRAFT_SCHEMA_VERSION = 1;
export const DRAFT_STORAGE_PREFIX = "vertoria.production-v3.draft.v1.";
export const DRAFT_SAVE_DEBOUNCE_MS = 500;

export type DraftConfig = {
  providerId: "evolink";
  modelId: string;
  duration: number;
  quality: string;
  aspectRatio: "9:16" | "16:9";
  generateAudio: boolean;
};
export type ProductionDraft = {
  schemaVersion: 1;
  projectId: string;
  updatedAt: string;
  selectedAssetId: string | null;
  referenceAssetIds: string[];
  referenceFiles?: Array<{ assetId: string; path: string; sha256: string }>;
  prompt: string;
  config: DraftConfig;
};
export type DraftStorage = Pick<Storage, "getItem" | "setItem" | "removeItem">;

export function draftStorageKey(projectId: string): string {
  return `${DRAFT_STORAGE_PREFIX}${encodeURIComponent(projectId)}`;
}

export function readProductionDraft(storage: Pick<DraftStorage, "getItem">, projectId: string): ProductionDraft | null {
  const raw = storage.getItem(draftStorageKey(projectId));
  if (!raw) return null;
  try {
    const value = JSON.parse(raw) as Partial<ProductionDraft>;
    if (value.schemaVersion !== DRAFT_SCHEMA_VERSION || value.projectId !== projectId || typeof value.updatedAt !== "string" || !Number.isFinite(Date.parse(value.updatedAt))) return null;
    if (!(value.selectedAssetId === null || typeof value.selectedAssetId === "string") || !Array.isArray(value.referenceAssetIds) || !value.referenceAssetIds.every(id => typeof id === "string") || typeof value.prompt !== "string" || value.prompt.length > 5000) return null;
    if (value.referenceFiles !== undefined && (!Array.isArray(value.referenceFiles) || !value.referenceFiles.every(file => file && typeof file.assetId === "string" && typeof file.path === "string" && file.path.length > 0 && file.path.length <= 1000 && !file.path.startsWith("/") && !/^[a-z]:/i.test(file.path) && !file.path.includes("\\") && file.path.split("/").every(part => part && part !== "." && part !== "..") && /^[a-f0-9]{64}$/i.test(file.sha256)))) return null;
    const config = value.config as Partial<DraftConfig> | undefined;
    if (!config || config.providerId !== "evolink" || typeof config.modelId !== "string" || !Number.isFinite(config.duration) || typeof config.quality !== "string" || (config.aspectRatio !== "9:16" && config.aspectRatio !== "16:9") || typeof config.generateAudio !== "boolean") return null;
    return value as ProductionDraft;
  } catch {
    return null;
  }
}

export function writeProductionDraft(storage: Pick<DraftStorage, "setItem">, draft: Omit<ProductionDraft, "schemaVersion" | "updatedAt">, now = new Date()): ProductionDraft {
  const saved: ProductionDraft = { ...draft, schemaVersion: DRAFT_SCHEMA_VERSION, updatedAt: now.toISOString() };
  storage.setItem(draftStorageKey(draft.projectId), JSON.stringify(saved));
  return saved;
}

export function discardProductionDraft(storage: Pick<DraftStorage, "removeItem">, projectId: string): void {
  storage.removeItem(draftStorageKey(projectId));
}

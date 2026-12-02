export type RelativeProjectPath = string & { readonly __brand: "RelativeProjectPath" };
export type ProjectKind = "NATIVE_VERTORIA" | "LEGACY_SDS";

export type CanonChapterSummary = {
  chapterId: string;
  status: string;
  canonStatus?: string;
  activeCanon: boolean;
  path: RelativeProjectPath;
  recordKind: "chapter" | "publication_copy";
  ordinal: number;
};

export type AssetAlias = {
  alias: string;
  canonicalAssetId: string;
  source: "asset_record" | "alias_index" | "both";
};

export type AssetSummary = {
  assetId: string;
  displayName: string;
  type: string;
  canonicalStatus: string;
  localPath: RelativeProjectPath | null;
  aliases: string[];
  referencePaths: RelativeProjectPath[];
  previewPath: RelativeProjectPath | null;
  /** Registered source hashes and file basenames; presentation metadata only. */
  sourceHashes?: Record<string, string>;
  originalFileNames?: string[];
};

export type VoiceAssetSummary = {
  assetId: string;
  status: string;
  scope: string | null;
  operationalPath: RelativeProjectPath | null;
};

export type ProjectWarning = {
  code:
    | "UNKNOWN_OPTIONAL_FIELD"
    | "MISSING_OPTIONAL_DOCUMENT"
    | "INVALID_OPTIONAL_DOCUMENT"
    | "LEGACY_METADATA_PRESENT"
    | "DUPLICATE_ALIAS_SOURCE"
    | "ALIAS_CONFLICT"
    | "ALIAS_COLLISION"
    | "ALIAS_TARGET_MISSING"
    | "VOICE_SOURCE_CONFLICT"
    | "UNREFERENCED_VOICE";
  message: string;
  path?: RelativeProjectPath;
  details?: Record<string, string>;
};

export type ProjectMetadata = {
  name: string;
  projectKind: ProjectKind;
  projectId: string | null;
  format: "SDS";
  schemaVersion: string;
  createdAt: string | null;
  canonManifestPath: RelativeProjectPath;
  assetRegistryPath: RelativeProjectPath;
  episodesRootPath: RelativeProjectPath;
};

export type ProjectSnapshot = {
  metadata: ProjectMetadata;
  canonChapters: CanonChapterSummary[];
  assets: AssetSummary[];
  aliases: AssetAlias[];
  voices: VoiceAssetSummary[];
  warnings: ProjectWarning[];
};

export const toRelativeProjectPath = (value: string): RelativeProjectPath =>
  value.replaceAll("\\", "/") as RelativeProjectPath;

export function resolveAssetId(
  aliasOrCanonicalId: string,
  snapshot: Pick<ProjectSnapshot, "assets" | "aliases">,
): string | undefined {
  const canonicalIds = new Set(snapshot.assets.map((asset) => asset.assetId));
  if (canonicalIds.has(aliasOrCanonicalId)) return aliasOrCanonicalId;

  const matches = new Set(
    snapshot.aliases
      .filter((entry) => entry.alias === aliasOrCanonicalId)
      .map((entry) => entry.canonicalAssetId),
  );
  return matches.size === 1 ? [...matches][0] : undefined;
}

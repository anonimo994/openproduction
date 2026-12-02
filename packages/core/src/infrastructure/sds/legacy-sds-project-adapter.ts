import { ProjectOpenError } from "../../application/errors.js";
import type { ProjectStorage } from "../../application/ports/project-storage.js";
import {
  toRelativeProjectPath,
  type AssetAlias,
  type AssetSummary,
  type CanonChapterSummary,
  type ProjectSnapshot,
  type ProjectWarning,
  type RelativeProjectPath,
  type VoiceAssetSummary,
} from "../../domain/model.js";
import {
  aliasesSchema,
  assetRegistrySchema,
  canonManifestSchema,
  projectManifestSchema,
  voiceRegistrySchema,
} from "./schemas.js";

const SDS_VERSION = "1.0";
const knownProjectFields = new Set([
  "project_name", "project_id", "project_root_strategy", "schema_version", "canon_manifest", "asset_registry",
  "episodes_root", "opening_root", "audio_root", "archive_root", "created_at", "migration_source",
]);

class SdsProjectSnapshotReader {
  constructor(private readonly storage: ProjectStorage) {}

  async open(): Promise<ProjectSnapshot> {
    const warnings: ProjectWarning[] = [];
    const manifestPath = toRelativeProjectPath("project.sds.json");
    if (!(await this.storage.exists(manifestPath))) {
      throw new ProjectOpenError("MISSING_REQUIRED_MANIFEST", "Required project.sds.json was not found", manifestPath);
    }

    const rawProject = await readJson(this.storage, manifestPath, "INVALID_PROJECT_MANIFEST");
    const parsedProject = projectManifestSchema.safeParse(rawProject);
    if (!parsedProject.success) {
      throw new ProjectOpenError("INVALID_PROJECT_MANIFEST", zodMessage(parsedProject.error), manifestPath);
    }
    const project = parsedProject.data;
    if (project.schema_version !== SDS_VERSION) {
      throw new ProjectOpenError(
        "UNSUPPORTED_SCHEMA_VERSION",
        `Unsupported SDS schema_version: ${project.schema_version}`,
        manifestPath,
      );
    }
    if (project.project_root_strategy !== "RELATIVE") {
      throw new ProjectOpenError("INVALID_PROJECT_MANIFEST", "project_root_strategy must be RELATIVE", manifestPath);
    }
    warnUnknownFields(rawProject, knownProjectFields, manifestPath, warnings);
    for (const value of [
      project.canon_manifest,
      project.asset_registry,
      project.episodes_root,
      project.opening_root,
      project.audio_root,
      project.archive_root,
      project.migration_source,
    ]) {
      if (value !== undefined) validateRelativePath(value, manifestPath);
    }

    const canonPath = toRelativeProjectPath(project.canon_manifest);
    const assetPath = toRelativeProjectPath(project.asset_registry);
    const rawCanon = await readRequiredJson(this.storage, canonPath);
    const canonParsed = canonManifestSchema.safeParse(rawCanon);
    if (!canonParsed.success) throw invalidRequired(canonPath, canonParsed.error);
    assertSchemaVersion(canonParsed.data.schema_version, canonPath);
    const rawAssets = await readRequiredJson(this.storage, assetPath);
    const assetsParsed = assetRegistrySchema.safeParse(rawAssets);
    if (!assetsParsed.success) throw invalidRequired(assetPath, assetsParsed.error);
    assertSchemaVersion(assetsParsed.data.schema_version, assetPath);

    const aliasesPath = toRelativeProjectPath(".studio/aliases.json");
    const voicesPath = toRelativeProjectPath("05_AUDIO/VOICES/voice-registry.json");
    const aliasDoc = await readOptionalJson(this.storage, aliasesPath, aliasesSchema, warnings);
    const voiceDoc = await readOptionalJson(this.storage, voicesPath, voiceRegistrySchema, warnings);
    const assetRecords = assetsParsed.data.assets;
    const canonicalIds = new Set(assetRecords.map((asset) => asset.asset_id));

    const canonChapters = buildCanon(canonParsed.data);
    const assets: AssetSummary[] = (await Promise.all(assetRecords.map(async (asset) => {
      const referencePaths = [...new Set([...(asset.references ?? []), ...extractMediaPaths(asset.forms), ...extractMediaPaths(asset.variants)])]
        .map((reference) => checkedPath(reference, assetPath)).sort(compareText);
      const localPath = asset.local_path ? checkedPath(asset.local_path, assetPath) : null;
      return {
        assetId: asset.asset_id,
        displayName: asset.display_name,
        type: asset.type,
        canonicalStatus: asset.canonical_status,
        localPath,
        aliases: [...new Set(asset.aliases ?? [])].sort(compareText),
        referencePaths,
        previewPath: await findAssetPreviewPath(this.storage, assetPath, localPath, referencePaths),
        sourceHashes: asset.source_hash ?? {},
        originalFileNames: [...new Set([localPath, ...referencePaths].filter((candidate): candidate is RelativeProjectPath => candidate !== null).map((candidate) => candidate.split("/").at(-1)!).filter(Boolean))],
      };
    }))).sort((left, right) => compareText(left.assetId, right.assetId));

    const aliases = buildAliases(assetRecords, aliasDoc?.asset_aliases ?? {}, canonicalIds, warnings);
    const voices = buildVoices(assetRecords, voiceDoc?.voices ?? [], aliasDoc?.voice_assets ?? {}, warnings);
    if (await this.storage.exists(toRelativeProjectPath("03_EPISODES/LEGACY_EP01/LEGACY-METADATA.json"))) {
      warnings.push({
        code: "LEGACY_METADATA_PRESENT",
        message: "Legacy episode metadata exists; media was not converted into Episode, Scene or Shot records.",
        path: toRelativeProjectPath("03_EPISODES/LEGACY_EP01/LEGACY-METADATA.json"),
      });
    }

    return {
      metadata: {
        name: project.project_name,
        projectKind: "LEGACY_SDS",
        projectId: project.project_id ?? null,
        format: "SDS",
        schemaVersion: project.schema_version,
        createdAt: project.created_at ?? null,
        canonManifestPath: canonPath,
        assetRegistryPath: assetPath,
        episodesRootPath: toRelativeProjectPath(project.episodes_root),
      },
      canonChapters,
      assets,
      aliases,
      voices,
      warnings: warnings.sort((left, right) => compareText(`${left.code}:${left.path ?? ""}:${left.message}`, `${right.code}:${right.path ?? ""}:${right.message}`)),
    };
  }
}

/** Reader for existing SDS projects without a Vertoria-owned native project ID. */
export class LegacySdsProjectAdapter extends SdsProjectSnapshotReader {
  override async open(): Promise<ProjectSnapshot> {
    const snapshot = await super.open();
    if (snapshot.metadata.projectId !== null) {
      throw new ProjectOpenError("PROJECT_KIND_MISMATCH", "A Vertoria-native project cannot be opened through the legacy SDS adapter");
    }
    return { ...snapshot, metadata: { ...snapshot.metadata, projectKind: "LEGACY_SDS" } };
  }
}

/** Reader for M2A-created projects, which use the current SDS 1.0 descriptor plus a stable project_id. */
export class NativeVertoriaProjectAdapter extends SdsProjectSnapshotReader {
  override async open(): Promise<ProjectSnapshot> {
    const snapshot = await super.open();
    if (!snapshot.metadata.projectId) {
      throw new ProjectOpenError("PROJECT_KIND_MISMATCH", "A native Vertoria project requires the project_id written by M2A");
    }
    return { ...snapshot, metadata: { ...snapshot.metadata, projectKind: "NATIVE_VERTORIA" } };
  }
}

function buildCanon(manifest: ReturnType<typeof canonManifestSchema.parse>): CanonChapterSummary[] {
  const chapters: CanonChapterSummary[] = manifest.chapters.map((chapter, index) => ({
    chapterId: chapter.chapter_id,
    status: chapter.status,
    canonStatus: chapter.status,
    activeCanon: chapter.active_canon,
    path: toRelativeProjectPath(chapter.markdown_path),
    recordKind: "chapter",
    ordinal: index + 1,
  }));
  const known = new Set(chapters.map((chapter) => chapter.chapterId));
  let nextOrdinal = chapters.length + 1;
  for (const publication of manifest.publication_copies ?? []) {
    if (known.has(publication.chapter_id)) continue;
    known.add(publication.chapter_id);
    chapters.push({
      chapterId: publication.chapter_id,
      status: publication.status,
      canonStatus: publication.canon_status ?? publication.status,
      activeCanon: publication.active_canon,
      path: toRelativeProjectPath(publication.docx_path),
      recordKind: "publication_copy",
      ordinal: nextOrdinal++,
    });
  }
  return chapters.sort((left, right) => compareText(left.chapterId, right.chapterId));
}

function buildAliases(
  assets: ReturnType<typeof assetRegistrySchema.parse>["assets"],
  index: Record<string, string[]>,
  canonicalIds: Set<string>,
  warnings: ProjectWarning[],
): AssetAlias[] {
  const entries = new Map<string, Map<string, Set<"asset_record" | "alias_index">>>();
  for (const asset of assets) {
    for (const alias of asset.aliases ?? []) addAlias(entries, alias, asset.asset_id, "asset_record");
  }
  for (const [canonicalId, names] of Object.entries(index)) {
    if (!canonicalIds.has(canonicalId)) {
      warnings.push({ code: "ALIAS_TARGET_MISSING", message: `Alias index target does not exist: ${canonicalId}` });
      continue;
    }
    for (const alias of names) {
      addAlias(entries, alias, canonicalId, "alias_index");
    }
  }

  const output: AssetAlias[] = [];
  for (const [alias, targets] of entries) {
    if (canonicalIds.has(alias)) {
      if ([...targets.keys()].some((id) => id !== alias)) {
        warnings.push({ code: "ALIAS_CONFLICT", message: `Alias is a canonical asset ID for a different asset: ${alias}`, details: { alias } });
      }
      continue;
    }
    if (targets.size > 1) warnings.push({ code: "ALIAS_CONFLICT", message: `Alias maps to different canonical assets: ${alias}`, details: { alias, canonicalAssetIds: [...targets.keys()].sort(compareText).join(",") } });
    for (const [id, sources] of [...targets.entries()].sort(([left], [right]) => compareText(left, right))) {
      output.push({ alias, canonicalAssetId: id, source: sources.size > 1 ? "both" : [...sources][0]! });
    }
  }
  return output.sort((left, right) => compareText(`${left.alias}:${left.canonicalAssetId}`, `${right.alias}:${right.canonicalAssetId}`));
}

function extractMediaPaths(value: unknown): string[] {
  const paths: string[] = [];
  const visit = (item: unknown, key = ""): void => {
    if (typeof item === "string") {
      if (/^(path|local_path|file|image|image_path|master|source|media_path|uri)$/i.test(key) && isVisualPath(item)) paths.push(item);
      return;
    }
    if (Array.isArray(item)) { for (const child of item) visit(child); return; }
    if (typeof item === "object" && item !== null) for (const [childKey, child] of Object.entries(item)) visit(child, childKey);
  };
  visit(value);
  return paths;
}

function isVisualPath(value: string): boolean {
  return /\.(png|jpe?g|webp|gif)$/i.test(value);
}

async function findAssetPreviewPath(
  storage: ProjectStorage,
  registryPath: RelativeProjectPath,
  localPath: RelativeProjectPath | null,
  references: RelativeProjectPath[],
): Promise<RelativeProjectPath | null> {
  for (const candidate of [localPath, ...references]) {
    if (!candidate || !isVisualPath(candidate)) continue;
    try { if (await storage.exists(candidate)) return candidate; }
    catch { return candidate; }
  }
  const names = [...new Set([localPath, ...references].filter((candidate): candidate is RelativeProjectPath => candidate !== null && isVisualPath(candidate)).map((candidate) => candidate.split("/").at(-1)!))];
  if (!names.length) return null;
  const registryDirectory = registryPath.slice(0, registryPath.lastIndexOf("/"));
  const matches: RelativeProjectPath[] = [];
  const pending: { path: RelativeProjectPath; depth: number }[] = [{ path: toRelativeProjectPath(registryDirectory), depth: 0 }];
  let inspected = 0;
  while (pending.length && inspected < 20_000 && matches.length < 2) {
    const current = pending.pop()!;
    let entries: RelativeProjectPath[];
    try { entries = await storage.list(current.path); } catch { continue; }
    for (const entry of entries) {
      inspected++;
      if (names.includes(entry.split("/").at(-1)!) && isVisualPath(entry)) {
        try { if ((await storage.stat(entry)).isFile) matches.push(entry); } catch { /* Ignore references that escape or cannot be read. */ }
      }
      if (current.depth < 12) {
        try { if ((await storage.stat(entry)).isDirectory) pending.push({ path: entry, depth: current.depth + 1 }); } catch { /* Do not follow invalid links. */ }
      }
      if (inspected >= 20_000 || matches.length >= 2) break;
    }
  }
  if (matches.length === 1) return matches[0]!;
  for (const candidate of references) if (isVisualPath(candidate) && await storage.exists(candidate)) return candidate;
  return null;
}

function buildVoices(
  assets: ReturnType<typeof assetRegistrySchema.parse>["assets"],
  registry: ReturnType<typeof voiceRegistrySchema.parse>["voices"],
  aliases: Record<string, { scope?: string | undefined; status?: string | undefined }>,
  warnings: ProjectWarning[],
): VoiceAssetSummary[] {
  const assetVoices = new Map(assets.filter((asset) => asset.type === "VOICE_ASSET").map((asset) => [asset.asset_id, asset]));
  const registryVoices = new Map(registry.map((voice) => [voice.asset_id, voice]));
  const ids = new Set([...assetVoices.keys(), ...registryVoices.keys(), ...Object.keys(aliases)]);

  return [...ids].sort(compareText).map((assetId) => {
    const asset = assetVoices.get(assetId);
    const dedicated = registryVoices.get(assetId);
    const alias = aliases[assetId];
    const assetMeta = asset?.voice_asset ?? undefined;
    const candidates = [
      { label: "voice registry", status: dedicated?.status, scope: dedicated?.scope },
      { label: "asset registry", status: asset?.canonical_status ?? assetMeta?.status, scope: assetMeta?.scope },
      { label: "alias index", status: alias?.status, scope: alias?.scope },
    ];
    for (const field of ["status", "scope"] as const) {
      const values = new Set(candidates.map((candidate) => candidate[field]).filter((value): value is string => Boolean(value)));
      if (values.size > 1) warnings.push({
        code: "VOICE_SOURCE_CONFLICT",
        message: `Voice ${assetId} has conflicting ${field} values; voice registry takes precedence.`,
        details: { assetId, field, values: [...values].sort(compareText).join(",") },
      });
    }
    if (!asset || !dedicated) warnings.push({
      code: "UNREFERENCED_VOICE",
      message: `Voice ${assetId} is present in only one primary registry.`,
      details: { assetId },
    });
    const pathValue = dedicated?.operational_path;
    return {
      assetId,
      status: dedicated?.status ?? assetMeta?.status ?? asset?.canonical_status ?? alias?.status ?? "UNKNOWN",
      scope: normalizeOptional(dedicated?.scope) ?? normalizeOptional(assetMeta?.scope) ?? normalizeOptional(alias?.scope) ?? null,
      operationalPath: pathValue ? checkedPath(pathValue, toRelativeProjectPath("05_AUDIO/VOICES/voice-registry.json")) : null,
    };
  });
}

function addAlias(
  map: Map<string, Map<string, Set<"asset_record" | "alias_index">>>,
  alias: string,
  canonicalId: string,
  source: "asset_record" | "alias_index",
): void {
  const targets = map.get(alias) ?? new Map<string, Set<"asset_record" | "alias_index">>();
  const sources = targets.get(canonicalId) ?? new Set<"asset_record" | "alias_index">();
  sources.add(source);
  targets.set(canonicalId, sources);
  map.set(alias, targets);
}

async function readOptionalJson<T>(
  storage: ProjectStorage,
  relativePath: RelativeProjectPath,
  schema: { safeParse(value: unknown): { success: true; data: T } | { success: false; error: { message: string } } },
  warnings: ProjectWarning[],
): Promise<T | undefined> {
  if (!(await storage.exists(relativePath))) {
    warnings.push({ code: "MISSING_OPTIONAL_DOCUMENT", message: `Optional document not found: ${relativePath}`, path: relativePath });
    return undefined;
  }
  const raw = await readJson(storage, relativePath, "INVALID_REQUIRED_SCHEMA");
  const parsed = schema.safeParse(raw);
  if (!parsed.success) {
    warnings.push({
      code: "INVALID_OPTIONAL_DOCUMENT",
      message: `Optional document is invalid and was ignored: ${relativePath}`,
      path: relativePath,
      details: { validation: parsed.error.message },
    });
    return undefined;
  }
  const version = (parsed.data as { schema_version?: unknown }).schema_version;
  if (typeof version === "string") assertSchemaVersion(version, relativePath);
  return parsed.data;
}

async function readRequiredJson(storage: ProjectStorage, path: RelativeProjectPath): Promise<unknown> {
  if (!(await storage.exists(path))) {
    throw new ProjectOpenError("MISSING_REQUIRED_MANIFEST", `Required document not found: ${path}`, path);
  }
  return readJson(storage, path, "INVALID_REQUIRED_SCHEMA");
}

async function readJson(storage: ProjectStorage, path: RelativeProjectPath, code: "INVALID_PROJECT_MANIFEST" | "INVALID_REQUIRED_SCHEMA"): Promise<unknown> {
  const text = await storage.readText(path);
  try {
    return JSON.parse(text) as unknown;
  } catch (cause) {
    throw new ProjectOpenError(code, `Invalid JSON in ${path}`, path, { cause });
  }
}

function validateRelativePath(value: string, sourcePath: RelativeProjectPath): void {
  if (isAbsoluteLike(value) || value.split(/[\\/]/).some((part) => part === "..")) {
    throw new ProjectOpenError("PATH_ESCAPE", `Manifest contains a non-relative path: ${value}`, sourcePath);
  }
}

function checkedPath(value: string, sourcePath: RelativeProjectPath): RelativeProjectPath {
  validateRelativePath(value, sourcePath);
  return toRelativeProjectPath(value);
}

function isAbsoluteLike(value: string): boolean {
  return value.startsWith("/") || value.startsWith("\\") || /^[A-Za-z]:/.test(value);
}

function warnUnknownFields(raw: unknown, known: Set<string>, path: RelativeProjectPath, warnings: ProjectWarning[]): void {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return;
  for (const key of Object.keys(raw)) {
    if (!known.has(key)) warnings.push({
      code: "UNKNOWN_OPTIONAL_FIELD",
      message: `Unrecognized project manifest field preserved by the reader: ${key}`,
      path,
      details: { field: key },
    });
  }
}

function invalidRequired(path: RelativeProjectPath, error: { message: string }): ProjectOpenError {
  return new ProjectOpenError("INVALID_REQUIRED_SCHEMA", error.message, path);
}

function assertSchemaVersion(version: string, path: RelativeProjectPath): void {
  if (version !== SDS_VERSION) {
    throw new ProjectOpenError("UNSUPPORTED_SCHEMA_VERSION", `Unsupported document schema_version: ${version}`, path);
  }
}

function zodMessage(error: { message: string }): string {
  return error.message;
}

function normalizeOptional(value: string | undefined): string | undefined {
  return value?.trim() ? value : undefined;
}

function compareText(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

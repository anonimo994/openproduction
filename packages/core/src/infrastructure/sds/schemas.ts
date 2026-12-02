import { z } from "zod";

const relativePath = z.string().min(1);

export const projectManifestSchema = z.object({
  project_name: z.string().min(1),
  project_id: z.string().uuid().optional(),
  project_root_strategy: z.string(),
  schema_version: z.string(),
  canon_manifest: relativePath,
  asset_registry: relativePath,
  episodes_root: relativePath,
  opening_root: relativePath,
  audio_root: relativePath,
  archive_root: relativePath,
  created_at: z.string().optional(),
  migration_source: relativePath.optional(),
}).passthrough();

export const canonManifestSchema = z.object({
  schema_version: z.string(),
  generated_at: z.string().optional(),
  allowed_statuses: z.array(z.string()).optional(),
  automation_policy: z.record(z.string(), z.array(z.string())).optional(),
  chapters: z.array(z.object({
    chapter_id: z.string().min(1),
    markdown_path: relativePath,
    status: z.string(),
    active_canon: z.boolean(),
  }).passthrough()),
  publication_copies: z.array(z.object({
    chapter_id: z.string().min(1),
    docx_path: relativePath,
    status: z.string(),
    canon_status: z.string().optional(),
    active_canon: z.boolean(),
  }).passthrough()).optional(),
}).passthrough();

const voiceAssetSchema = z.object({
  scope: z.string().optional(),
  status: z.string().optional(),
}).passthrough();

export const assetRegistrySchema = z.object({
  schema_version: z.string(),
  generated_at: z.string().optional(),
  provider_agnostic: z.boolean().optional(),
  asset_id_constraints: z.object({ max_length: z.number(), charset: z.string() }).passthrough().optional(),
  assets: z.array(z.object({
    asset_id: z.string().min(1),
    display_name: z.string(),
    type: z.string(),
    canonical_status: z.string(),
    local_path: z.string().optional(),
    aliases: z.array(z.string()).optional(),
    forms: z.array(z.unknown()).optional(),
    variants: z.array(z.unknown()).optional(),
    references: z.array(z.string()).optional(),
    voice_asset: voiceAssetSchema.nullable().optional(),
    provider_provenance: z.array(z.unknown()).optional(),
    source_hash: z.record(z.string(), z.string()).optional(),
  }).passthrough()),
}).passthrough();

export const aliasesSchema = z.object({
  asset_aliases: z.record(z.string(), z.array(z.string())).optional(),
  voice_assets: z.record(z.string(), voiceAssetSchema).optional(),
}).passthrough();

export const voiceRegistrySchema = z.object({
  schema_version: z.string(),
  voices: z.array(z.object({
    asset_id: z.string().min(1),
    type: z.string().optional(),
    scope: z.string().optional(),
    status: z.string().optional(),
    operational_path: z.string().optional(),
    provider_components: z.array(z.unknown()).optional(),
    duplicate_archive: z.array(z.string()).optional(),
  }).passthrough()),
}).passthrough();

export type ProjectManifest = z.infer<typeof projectManifestSchema>;
export type CanonManifest = z.infer<typeof canonManifestSchema>;
export type AssetRegistry = z.infer<typeof assetRegistrySchema>;
export type AliasesDocument = z.infer<typeof aliasesSchema>;
export type VoiceRegistry = z.infer<typeof voiceRegistrySchema>;

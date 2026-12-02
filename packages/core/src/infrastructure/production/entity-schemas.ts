import { z } from "zod";

const version = z.literal("1.0");
const id = z.uuid();
const code = z.string().regex(/^[A-Z][A-Z0-9_-]{0,31}$/);
const status = z.enum(["DRAFT", "ACTIVE", "ARCHIVED"]);
const utc = z.iso.datetime({ offset: false });
const optionalText = z.string().nullable();
const common = {
  schema_version: version,
  id,
  code,
  status,
  version: z.number().int().min(1),
  created_at: utc,
  updated_at: utc,
};
const adaptationBreakdown = z.object({ link: z.object({ projectId: z.string().min(1), workId: z.string().min(1), strategyId: z.string().min(1), editorialWorkId: z.uuid() }).strict(), episodeNumber: z.number().int().positive(), sourceNodeIds: z.array(z.uuid()) }).strict();
const screenplay = z.object({ heading: z.string().min(1).max(240), blocks: z.array(z.object({ type: z.enum(["ACTION", "CHARACTER", "DIALOGUE", "PARENTHETICAL"]), text: z.string().max(10_000) }).strict()).max(200), estimatedDurationSeconds: z.number().int().min(0).max(86_400).nullable() }).strict();

export const episodeDocumentSchema = z.object({
  ...common,
  entity_type: z.literal("episode"),
  title: optionalText,
  description: optionalText,
  adaptation_breakdown: adaptationBreakdown.optional(),
}).passthrough();

export const sceneDocumentSchema = z.object({
  ...common,
  entity_type: z.literal("scene"),
  episode_id: id,
  title: optionalText,
  description: optionalText,
  order: z.number().int().min(0),
  dramatic_purpose: optionalText.optional(),
  narrative_origin_node_id: z.uuid().nullable().optional(),
  screenplay: screenplay.optional(),
}).passthrough();

export const shotDocumentSchema = z.object({
  ...common,
  entity_type: z.literal("shot"),
  scene_id: id,
  description: z.string(),
  order: z.number().int().min(0),
  duration_ms: z.number().int().min(0).nullable(),
}).passthrough();

export type EpisodeDocument = z.infer<typeof episodeDocumentSchema>;
export type SceneDocument = z.infer<typeof sceneDocumentSchema>;
export type ShotDocument = z.infer<typeof shotDocumentSchema>;

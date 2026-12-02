import { z } from "zod";

export const NORMALIZATION_VERSION = "1";
export const NormalizationStatusSchema = z.enum(["NOT_NORMALIZED", "READY", "UNAVAILABLE", "STALE", "FAILED"]);
export type NormalizationStatus = z.infer<typeof NormalizationStatusSchema>;

export const NarrativeBlockKindSchema = z.enum(["HEADING", "PARAGRAPH", "TEXT_BLOCK"]);
export const SourceLocatorSchema = z.object({
  sourceId: z.string().regex(/^SRC_[a-f0-9-]{32,36}$/i),
  normalizedStart: z.number().int().nonnegative(),
  normalizedEnd: z.number().int().nonnegative(),
  lineStart: z.number().int().positive().optional(),
  lineEnd: z.number().int().positive().optional(),
  headingLevel: z.number().int().min(1).max(6).optional(),
  pageStart: z.number().int().positive().optional(),
  pageEnd: z.number().int().positive().optional(),
}).strict();

export const NarrativeBlockSchema = z.object({
  blockId: z.string().regex(/^NB_[a-f0-9]{32}$/),
  sourceId: z.string().regex(/^SRC_[a-f0-9-]{32,36}$/i),
  ordinal: z.number().int().positive(),
  kind: NarrativeBlockKindSchema,
  startOffset: z.number().int().nonnegative(),
  endOffset: z.number().int().positive(),
  locator: SourceLocatorSchema,
}).strict().refine((block) => block.endOffset > block.startOffset && block.locator.normalizedStart === block.startOffset && block.locator.normalizedEnd === block.endOffset && block.locator.sourceId === block.sourceId, "invalid block range/locator");

export const NormalizedStructureSchema = z.object({
  structureVersion: z.literal(1),
  sourceId: z.string().regex(/^SRC_[a-f0-9-]{32,36}$/i),
  normalizationVersion: z.string().min(1),
  inputTextSha256: z.string().regex(/^[a-f0-9]{64}$/),
  normalizedTextSha256: z.string().regex(/^[a-f0-9]{64}$/),
  offsetUnit: z.literal("UTF16_CODE_UNITS"),
  blocks: z.array(NarrativeBlockSchema),
}).strict();

export const NormalizationMetadataSchema = z.object({
  status: NormalizationStatusSchema,
  normalizationVersion: z.string().min(1),
  inputTextSha256: z.string().regex(/^[a-f0-9]{64}$/).optional(),
  normalizedTextSha256: z.string().regex(/^[a-f0-9]{64}$/).optional(),
  normalizedTextRelativePath: z.string().optional(),
  structureRelativePath: z.string().optional(),
  generatedAt: z.string().datetime(),
  blockCount: z.number().int().nonnegative().optional(),
  characterCount: z.number().int().nonnegative().optional(),
  unavailableReason: z.enum(["NO_TEXT_LAYER", "PASSWORD_PROTECTED", "EXTRACTION_FAILED"]).optional(),
}).strict();

export type NarrativeBlockKind = z.infer<typeof NarrativeBlockKindSchema>;
export type SourceLocator = z.infer<typeof SourceLocatorSchema>;
export type NarrativeBlock = z.infer<typeof NarrativeBlockSchema>;
export type NormalizedStructure = z.infer<typeof NormalizedStructureSchema>;
export type NormalizationMetadata = z.infer<typeof NormalizationMetadataSchema>;

export type NormalizedNarrativeSource = {
  sourceId: string;
  normalizationVersion: string;
  inputTextSha256: string;
  normalizedTextSha256: string;
  normalizedTextRelativePath: string;
  structureRelativePath: string;
  normalizationStatus: Exclude<NormalizationStatus, "NOT_NORMALIZED">;
  generatedAt: string;
  blocks: NarrativeBlock[];
};

import { z } from "zod";

export const REVIEW_STATES = ["UNREVIEWED", "ACCEPTED", "REJECTED"] as const;
export const DISCOVERY_VERSION = "3" as const;
export const ReviewedWorkSchema = z.object({workId:z.string().regex(/^WORKR_[a-f0-9]{32}$/),title:z.string().min(1),titleOrigin:z.enum(["CANDIDATE","USER_PROVIDED"]),titleCandidateId:z.string().optional(),sourceIds:z.array(z.string()).min(1),divisionCandidateIds:z.array(z.string()),sourceSnapshots:z.array(z.object({sourceId:z.string(),normalizedTextSha256:z.string().optional(),normalizationVersion:z.string().optional()}).strict()),confirmedAt:z.string().datetime(),actor:z.literal("USER"),reviewStatus:z.literal("USER_CONFIRMED")}).strict();
export const BlockDiscoveryEvidenceSchema = z.object({ evidenceType:z.literal("CONTENT_BLOCK").optional(), sourceId: z.string(), blockId: z.string(), locator: z.record(z.string(), z.unknown()), snippet: z.string().min(1) }).strict();
export const MetadataDiscoveryEvidenceSchema = z.object({ evidenceType:z.literal("SOURCE_METADATA"), sourceId:z.string(), field:z.literal("displayName"), value:z.string().min(1) }).strict();
export const DiscoveryEvidenceSchema = z.union([BlockDiscoveryEvidenceSchema,MetadataDiscoveryEvidenceSchema]);
const CandidateBase = { candidateId: z.string().regex(/^DC_[a-f0-9]{32}$/), confidence: z.number().min(0).max(1), method: z.string(), reasons: z.array(z.string()).min(1), evidence: BlockDiscoveryEvidenceSchema, reviewStatus: z.enum(REVIEW_STATES) };
export const ProjectDiscoverySchema = z.object({
  schemaVersion: z.literal("1"), discoveryId: z.string().regex(/^DISC_[a-f0-9]{32}$/), projectId: z.string(), discoveryVersion: z.enum(["1","2","3"]), generatedAt: z.string().datetime(), status: z.enum(["READY", "PARTIAL"]),
  sourceSnapshots: z.array(z.object({ sourceId: z.string(), displayName: z.string(), format: z.enum(["TXT", "MARKDOWN", "DOCX", "PDF"]), normalizationStatus: z.string(), normalizedTextSha256: z.string().optional(), normalizationVersion: z.string().optional(), blockCount: z.number().int().nonnegative(), characterCount: z.number().int().nonnegative(), provenance:z.record(z.string(),z.unknown()).optional() }).strict()),
  reviewedWorks:z.array(ReviewedWorkSchema).optional(),
  workCandidates: z.array(z.object({ ...CandidateBase, workCandidateId: z.string(), titleCandidateId: z.string().optional(), sourceIds: z.array(z.string()).min(1) }).strict()),
  titleCandidates: z.array(z.object({ ...CandidateBase, titleCandidateId: z.string(), sourceId: z.string(), title: z.string().min(1) }).strict()),
  sourceRoleCandidates: z.array(z.object({ candidateId:CandidateBase.candidateId, confidence:CandidateBase.confidence, method:CandidateBase.method, reasons:CandidateBase.reasons, evidence:z.union([DiscoveryEvidenceSchema,z.array(DiscoveryEvidenceSchema)]), reviewStatus:CandidateBase.reviewStatus, sourceId: z.string(), role: z.enum(["PRIMARY_NARRATIVE", "SECONDARY_NARRATIVE", "SUPPLEMENTAL", "REFERENCE", "UNKNOWN", "ADAPTATION"]) }).strict()),
  structureCandidates: z.array(z.object({ ...CandidateBase, sourceId: z.string(), type: z.enum(["PART", "PROLOGUE", "CHAPTER", "EPILOGUE", "APPENDIX", "SECTION", "UNKNOWN_DIVISION"]), labelText: z.string(), ordinalCandidate: z.number().int().positive().optional(), level: z.number().int().positive(), parentCandidateId:z.string().optional(), startBlockId: z.string(), startOffset: z.number().int().nonnegative(), endBlockId: z.string().optional(), endOffset: z.number().int().nonnegative().optional() }).strict()),
  ambiguities: z.array(z.object({ ambiguityId: z.string(), code: z.enum(["MULTIPLE_TITLE_CANDIDATES", "UNCLEAR_SOURCE_ROLE", "POSSIBLE_DUPLICATE_STRUCTURE", "NON_SEQUENTIAL_NUMBERING", "UNAVAILABLE_SOURCE"]), sourceIds: z.array(z.string()), candidateIds: z.array(z.string()), message: z.string() }).strict()),
}).strict();
export type ProjectDiscovery = z.infer<typeof ProjectDiscoverySchema>;
export type DiscoveryEvidence = z.infer<typeof DiscoveryEvidenceSchema>;
export type DiscoveryBlock = { blockId: string; ordinal: number; kind: "HEADING" | "PARAGRAPH" | "TEXT_BLOCK"; startOffset: number; endOffset: number; locator: Record<string, unknown> };
export type DiscoverySource = { sourceId: string; displayName: string; format: "TXT"|"MARKDOWN"|"DOCX"|"PDF"; status: string; text?: string; normalizationVersion?: string; normalizedTextSha256?: string; provenance?:Record<string,unknown>; blocks: DiscoveryBlock[] };

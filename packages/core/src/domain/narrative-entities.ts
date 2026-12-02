import { z } from "zod";
import { SourceLocatorSchema } from "./normalized-narrative-source.js";

export const ENTITY_EXTRACTION_VERSION = "7" as const;
export const NarrativeEntityTypeSchema = z.enum(["CHARACTER", "LOCATION", "ORGANIZATION", "CREATURE", "OBJECT", "FAMILY_HOUSE", "POWER_ABILITY", "UNKNOWN"]);
export const EntityReviewStatusSchema = z.enum(["UNREVIEWED", "ACCEPTED", "REJECTED"]);
export const EntityMentionSchema = z.object({
  mentionId: z.string().regex(/^EM_[a-f0-9]{32}$/), candidateId: z.string().regex(/^EC_[a-f0-9]{32}$/),
  sourceId: z.string().regex(/^SRC_[a-f0-9-]{32,36}$/i), blockId: z.string().regex(/^NB_[a-f0-9]{32}$/),
  startOffset: z.number().int().nonnegative(), endOffset: z.number().int().positive(), surfaceText: z.string().min(1),
  locator: SourceLocatorSchema, method: z.string().min(1), confidence: z.number().min(0).max(1),
  assignmentStatus:z.enum(["ASSIGNED_TO_ENTITY","NOT_ENTITY_USE","UNRESOLVED"]).optional(), assignedEntityId:z.string().uuid().optional(),
}).strict().refine((mention) => mention.endOffset > mention.startOffset && mention.endOffset - mention.startOffset === mention.surfaceText.length && mention.locator.sourceId === mention.sourceId && mention.locator.normalizedStart === mention.startOffset && mention.locator.normalizedEnd === mention.endOffset, "mention locator must match its UTF-16 range");

export const EntityAliasCandidateSchema = z.object({
  aliasCandidateId: z.string().regex(/^EA_[a-f0-9]{32}$/), candidateId: z.string().regex(/^EC_[a-f0-9]{32}$/),
  alias: z.string().min(1), mentionIds: z.array(z.string().regex(/^EM_[a-f0-9]{32}$/)).min(1),
  confidence: z.number().min(0).max(1), reviewStatus: EntityReviewStatusSchema,
}).strict();

export const NarrativeEntityCandidateSchema = z.object({
  candidateId: z.string().regex(/^EC_[a-f0-9]{32}$/), workCandidateId: z.string().min(1), sourceId: z.string().regex(/^SRC_[a-f0-9-]{32,36}$/i), reviewedWorkId:z.string().optional(), sourceIds:z.array(z.string()).optional(),
  nameCandidate: z.string().min(1), typeCandidate: NarrativeEntityTypeSchema, confidence: z.number().min(0).max(1),
  methods: z.array(z.string().min(1)).min(1), reasons: z.array(z.string().min(1)).min(1),
  mentionIds: z.array(z.string().regex(/^EM_[a-f0-9]{32}$/)).min(1), aliasCandidates: z.array(EntityAliasCandidateSchema),
  reviewStatus: EntityReviewStatusSchema, reviewedType: NarrativeEntityTypeSchema.optional(), displayNameOverride: z.string().min(1).max(200).optional(),
  entityId: z.string().uuid().optional(), origin: z.enum(["DETERMINISTIC", "USER_CREATED"]), extractionVersion: z.enum(["1","2","3","4","5","6","7"]),
}).strict();

export const NarrativeEntityAmbiguitySchema = z.object({
  ambiguityId: z.string().regex(/^EAMB_[a-f0-9]{32}$/), code: z.enum(["POSSIBLE_DUPLICATE_ENTITY", "AMBIGUOUS_ENTITY_TYPE", "POSSIBLE_ALIAS", "NAME_COLLISION"]),
  sourceIds: z.array(z.string()), candidateIds: z.array(z.string()), aliasCandidateIds: z.array(z.string()), message: z.string().min(1),
  reviewStatus: EntityReviewStatusSchema,
}).strict();

export const ConfirmedNarrativeEntitySchema = z.object({
  entityId: z.string().uuid(), candidateId: z.string().regex(/^EC_[a-f0-9]{32}$/), workCandidateId: z.string().min(1), sourceId: z.string(), sourceIds:z.array(z.string()).optional(), workIds:z.array(z.string()).optional(),
  displayName: z.string().min(1), surfaceForms:z.array(z.string().min(1)).optional(), type: NarrativeEntityTypeSchema, mentionIds: z.array(z.string()), origin: z.enum(["EXTRACTED", "USER_CREATED"]),
  createdAt: z.string().datetime(),
}).strict();

export const NarrativeEntityExtractionSchema = z.object({
  schemaVersion: z.literal("1"), entityExtractionVersion: z.enum(["1","2","3","4","5","6","7"]), generatedAt: z.string().datetime(),
  projectId: z.string(), status: z.enum(["READY", "PARTIAL"]),
  sourceSnapshots: z.array(z.object({ sourceId: z.string(), workCandidateId: z.string().optional(), normalizationStatus: z.string(), normalizedTextSha256: z.string().optional(), normalizationVersion: z.string().optional(), blockCount: z.number().int().nonnegative(), characterCount: z.number().int().nonnegative() }).strict()),
  candidates: z.array(NarrativeEntityCandidateSchema), mentions: z.array(EntityMentionSchema), ambiguities: z.array(NarrativeEntityAmbiguitySchema),
  confirmedEntities: z.array(ConfirmedNarrativeEntitySchema),
}).strict().superRefine((artifact, context) => {
  const candidateIds = new Set(artifact.candidates.map((item) => item.candidateId));
  const mentionIds = new Set(artifact.mentions.map((item) => item.mentionId));
  for (const mention of artifact.mentions) if (!candidateIds.has(mention.candidateId)) context.addIssue({ code: "custom", path: ["mentions"], message: "mention references an unknown candidate" });
  for (const candidate of artifact.candidates) {
    if (candidate.mentionIds.some((id) => !mentionIds.has(id))) context.addIssue({ code: "custom", path: ["candidates"], message: "candidate references an unknown mention" });
    if (candidate.aliasCandidates.some((item) => item.candidateId !== candidate.candidateId || item.mentionIds.some((id) => !mentionIds.has(id)))) context.addIssue({ code: "custom", path: ["candidates"], message: "alias candidate references inconsistent evidence" });
  }
}).refine((artifact) => artifact.confirmedEntities.every((entity) => entity.origin === "USER_CREATED" || entity.candidateId.length > 0), "confirmed entity must retain its source candidate");

export type NarrativeEntityType = z.infer<typeof NarrativeEntityTypeSchema>;
export type EntityReviewStatus = z.infer<typeof EntityReviewStatusSchema>;
export type EntityMention = z.infer<typeof EntityMentionSchema>;
export type EntityAliasCandidate = z.infer<typeof EntityAliasCandidateSchema>;
export type NarrativeEntityCandidate = z.infer<typeof NarrativeEntityCandidateSchema>;
export type NarrativeEntityAmbiguity = z.infer<typeof NarrativeEntityAmbiguitySchema>;
export type ConfirmedNarrativeEntity = z.infer<typeof ConfirmedNarrativeEntitySchema>;
export type NarrativeEntityExtraction = z.infer<typeof NarrativeEntityExtractionSchema>;

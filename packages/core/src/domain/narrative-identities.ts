import { z } from "zod";

export const NARRATIVE_IDENTITY_SCHEMA_VERSION = 1;
export const NarrativeEditorialStatusSchema = z.enum(["DRAFT", "SUGGESTED", "REVIEWED", "ACCEPTED_EDITORIALLY", "REJECTED", "CONFLICTING"]);
export const NarrativeIdentityOriginSchema = z.enum(["MANUAL", "EXTRACTED", "AI_SUGGESTED", "IMPORTED"]);
export const NarrativeRelationshipDirectionSchema = z.enum(["DIRECTED", "SYMMETRIC"]);
export const GenealogyKindSchema = z.enum(["PARENTAGE", "SIBLING", "PARTNERSHIP"]);
export const GenealogySourceRoleSchema = z.enum(["PARENT", "CHILD"]);
export const GenealogySemanticsSchema = z.object({
  kind: GenealogyKindSchema,
  /** For directed parentage only: meaning of the first participant in a directed relation. */
  sourceRole: GenealogySourceRoleSchema.optional(),
}).strict().superRefine((semantics, ctx) => {
  if (semantics.kind === "PARENTAGE" && !semantics.sourceRole) ctx.addIssue({ code: "custom", path: ["sourceRole"], message: "Parentage semantics require an explicit source role." });
  if (semantics.kind !== "PARENTAGE" && semantics.sourceRole) ctx.addIssue({ code: "custom", path: ["sourceRole"], message: "Only parentage semantics accept a source role." });
});

const genealogyTypeSemantics = GenealogySemanticsSchema.nullable().optional();

export const NarrativeIdentitySchema = z.object({
  identityId: z.string().uuid(), projectId: z.string().min(1),
  type: z.string().min(1), customTypeLabel: z.string().min(1).optional(),
  primaryName: z.string().trim().min(1).max(200), aliases: z.array(z.string().trim().min(1).max(200)),
  description: z.string().max(20_000).optional(), workIds: z.array(z.string().min(1)),
  origin: NarrativeIdentityOriginSchema, editorialStatus: NarrativeEditorialStatusSchema,
  provenance: z.array(z.string().min(1)), evidenceRefs: z.array(z.string().min(1)),
  legacyEntityId: z.string().uuid().optional(), sourceCandidateIds: z.array(z.string().min(1)), mentionIds: z.array(z.string().min(1)),
  revision: z.number().int().positive(), createdAt: z.string().datetime(), updatedAt: z.string().datetime(),
  history: z.array(z.object({ revision: z.number().int().positive(), changedAt: z.string().datetime(), actor: z.literal("USER"), summary: z.string().min(1) }).strict()),
}).strict().superRefine((identity, ctx) => {
  if (identity.type === "CUSTOM" && !identity.customTypeLabel?.trim()) ctx.addIssue({ code: "custom", path: ["customTypeLabel"], message: "CUSTOM identities require a label." });
});
export const NarrativeIdentityInputSchema = z.object({
  type: z.string().min(1), customTypeLabel: z.string().min(1).optional(), primaryName: z.string().trim().min(1).max(200),
  aliases: z.array(z.string().trim().min(1).max(200)), description: z.string().max(20_000).optional(), workIds: z.array(z.string().min(1)),
  provenance: z.array(z.string().min(1)), evidenceRefs: z.array(z.string().min(1)),
}).strict().superRefine((identity, ctx) => {
  if (identity.type === "CUSTOM" && !identity.customTypeLabel?.trim()) ctx.addIssue({ code: "custom", path: ["customTypeLabel"], message: "CUSTOM identities require a label." });
});

export const RelationshipTypeDefinitionSchema = z.object({
  relationshipTypeId: z.string().uuid(), projectId: z.string().min(1), name: z.string().trim().min(1).max(120),
  description: z.string().max(4000).optional(), category: z.string().trim().min(1).max(80),
  compatibleIdentityTypes: z.array(z.string().min(1)), directionality: NarrativeRelationshipDirectionSchema,
  genealogySemantics: genealogyTypeSemantics,
  inverseTypeId: z.string().uuid().nullable().optional(), aliases: z.array(z.string().trim().min(1).max(120)),
  status: z.enum(["ACTIVE", "ARCHIVED"]), origin: z.enum(["SYSTEM", "USER"]), revision: z.number().int().positive(),
  createdAt: z.string().datetime(), updatedAt: z.string().datetime(),
  history: z.array(z.object({ revision: z.number().int().positive(), changedAt: z.string().datetime(), actor: z.literal("USER"), summary: z.string().min(1) }).strict()),
}).strict().superRefine((type, ctx) => {
  if (type.genealogySemantics?.kind === "PARENTAGE" && type.directionality !== "DIRECTED") ctx.addIssue({ code: "custom", path: ["genealogySemantics"], message: "Parentage types must be directed." });
});
export const RelationshipTypeInputBaseSchema = z.object({
  name: z.string().trim().min(1).max(120), description: z.string().max(4000).optional(), category: z.string().trim().min(1).max(80),
  compatibleIdentityTypes: z.array(z.string().min(1)), directionality: NarrativeRelationshipDirectionSchema,
  genealogySemantics: genealogyTypeSemantics,
  inverseTypeId: z.string().uuid().nullable().optional(), aliases: z.array(z.string().trim().min(1).max(120)),
}).strict();
export const RelationshipTypeInputSchema = RelationshipTypeInputBaseSchema.superRefine((type, ctx) => {
  if (type.genealogySemantics?.kind === "PARENTAGE" && type.directionality !== "DIRECTED") ctx.addIssue({ code: "custom", path: ["genealogySemantics"], message: "Parentage types must be directed." });
});

export const NarrativeRelationshipSchema = z.object({
  relationshipId: z.string().uuid(), projectId: z.string().min(1), workIds: z.array(z.string().min(1)),
  relationshipTypeId: z.string().uuid(), participants: z.array(z.object({ identityId: z.string().uuid(), role: z.string().trim().min(1).max(120) }).strict()).min(2),
  direction: NarrativeRelationshipDirectionSchema, description: z.string().max(20_000).optional(),
  period: z.object({ label: z.string().min(1).max(200).optional(), start: z.string().max(100).optional(), end: z.string().max(100).optional() }).strict().optional(),
  evidenceRefs: z.array(z.string().min(1)), provenance: z.array(z.string().min(1)), origin: NarrativeIdentityOriginSchema,
  editorialStatus: NarrativeEditorialStatusSchema, canonFactIds: z.array(z.string().uuid()), revision: z.number().int().positive(),
  createdAt: z.string().datetime(), updatedAt: z.string().datetime(),
  history: z.array(z.object({ revision: z.number().int().positive(), changedAt: z.string().datetime(), actor: z.literal("USER"), summary: z.string().min(1) }).strict()),
}).strict().superRefine((relationship, ctx) => {
  if (new Set(relationship.participants.map((participant) => participant.identityId)).size !== relationship.participants.length) ctx.addIssue({ code: "custom", path: ["participants"], message: "relationship participants must be unique" });
});
export const NarrativeRelationshipInputSchema = z.object({
  relationshipTypeId: z.string().uuid(), participants: z.array(z.object({ identityId: z.string().uuid(), role: z.string().trim().min(1).max(120) }).strict()).min(2),
  direction: NarrativeRelationshipDirectionSchema, workIds: z.array(z.string().min(1)), description: z.string().max(20_000).optional(),
  period: z.object({ label: z.string().min(1).max(200).optional(), start: z.string().max(100).optional(), end: z.string().max(100).optional() }).strict().optional(),
  evidenceRefs: z.array(z.string().min(1)), provenance: z.array(z.string().min(1)), editorialStatus: NarrativeEditorialStatusSchema.optional(),
}).strict().superRefine((relationship, ctx) => {
  if (new Set(relationship.participants.map((participant) => participant.identityId)).size !== relationship.participants.length) ctx.addIssue({ code: "custom", path: ["participants"], message: "relationship participants must be unique" });
});

export const NarrativeIdentityRegistrySchema = z.object({
  schemaVersion: z.literal(NARRATIVE_IDENTITY_SCHEMA_VERSION), projectId: z.string().min(1), revision: z.number().int().nonnegative(),
  identities: z.array(NarrativeIdentitySchema), relationshipTypes: z.array(RelationshipTypeDefinitionSchema),
  relationships: z.array(NarrativeRelationshipSchema), idempotency: z.array(z.object({ key: z.string().min(1), payloadHash: z.string().regex(/^[a-f0-9]{64}$/), identityId: z.string().uuid() }).strict()),
}).strict().superRefine((registry, ctx) => {
  const identityIds = new Set<string>();
  for (const identity of registry.identities) {
    if (identity.projectId !== registry.projectId) ctx.addIssue({ code: "custom", path: ["identities"], message: "identity project mismatch" });
    if (identityIds.has(identity.identityId)) ctx.addIssue({ code: "custom", path: ["identities"], message: "duplicate identityId" });
    identityIds.add(identity.identityId);
  }
  const typeIds = new Set<string>();
  for (const type of registry.relationshipTypes) {
    if (type.projectId !== registry.projectId) ctx.addIssue({ code: "custom", path: ["relationshipTypes"], message: "relationship type project mismatch" });
    if (typeIds.has(type.relationshipTypeId)) ctx.addIssue({ code: "custom", path: ["relationshipTypes"], message: "duplicate relationshipTypeId" });
    typeIds.add(type.relationshipTypeId);
  }
  const relationshipIds = new Set<string>();
  for (const relationship of registry.relationships) {
    if (relationship.projectId !== registry.projectId) ctx.addIssue({ code: "custom", path: ["relationships"], message: "relationship project mismatch" });
    if (relationshipIds.has(relationship.relationshipId)) ctx.addIssue({ code: "custom", path: ["relationships"], message: "duplicate relationshipId" });
    relationshipIds.add(relationship.relationshipId);
  }
});

export type NarrativeIdentity = z.infer<typeof NarrativeIdentitySchema>;
export type RelationshipTypeDefinition = z.infer<typeof RelationshipTypeDefinitionSchema>;
export type NarrativeRelationship = z.infer<typeof NarrativeRelationshipSchema>;
export type NarrativeIdentityRegistry = z.infer<typeof NarrativeIdentityRegistrySchema>;
export type GenealogySemantics = z.infer<typeof GenealogySemanticsSchema>;
export type GenealogyKind = z.infer<typeof GenealogyKindSchema>;
export type GenealogySourceRole = z.infer<typeof GenealogySourceRoleSchema>;

/** Defaults are project records, not a closed type enum; custom definitions remain editable. */
export const DEFAULT_RELATIONSHIP_TYPES = [
  { name: "Familiar", category: "FAMILY", compatibleIdentityTypes: [], directionality: "DIRECTED", aliases: ["parentesco"] },
  { name: "Amistad", category: "SOCIAL", compatibleIdentityTypes: [], directionality: "SYMMETRIC", aliases: ["amistad"] },
  { name: "Alianza", category: "SOCIAL", compatibleIdentityTypes: [], directionality: "SYMMETRIC", aliases: ["aliado"] },
] as const;

import { createHash, randomUUID } from "node:crypto";
import type { ProjectSnapshot } from "../domain/model.js";
import { DEFAULT_RELATIONSHIP_TYPES, NarrativeIdentityInputSchema, NarrativeIdentitySchema, NarrativeRelationshipInputSchema, NarrativeRelationshipSchema, RelationshipTypeDefinitionSchema, RelationshipTypeInputSchema, type GenealogySemantics, type NarrativeIdentity, type NarrativeRelationship, type NarrativeIdentityRegistry, type RelationshipTypeDefinition } from "../domain/narrative-identities.js";
import { NarrativeEntityTypeSchema } from "../domain/narrative-entities.js";
import type { NarrativeEntityStore } from "../infrastructure/narrative-entity-store.js";
import { NarrativeIdentityStore, payloadHash } from "../infrastructure/narrative-identity-store.js";
import type { ProjectDiscoveryStore } from "../infrastructure/project-discovery-store.js";

export type IdentityInput = { type: string; customTypeLabel?: string; primaryName: string; aliases?: string[]; description?: string; workIds?: string[]; provenance?: string[]; evidenceRefs?: string[] };
export type RelationshipTypeInput = { name: string; description?: string; category: string; compatibleIdentityTypes?: string[]; directionality: "DIRECTED" | "SYMMETRIC"; genealogySemantics?: GenealogySemantics | null; inverseTypeId?: string | null; aliases?: string[] };
export type RelationshipInput = { relationshipTypeId: string; participants: { identityId: string; role: string }[]; direction: "DIRECTED" | "SYMMETRIC"; workIds?: string[]; description?: string; period?: { label?: string; start?: string; end?: string }; evidenceRefs?: string[]; provenance?: string[]; editorialStatus?: NarrativeRelationship["editorialStatus"] };

export class NarrativeIdentityError extends Error { constructor(readonly code: string, message: string) { super(message); this.name = "NarrativeIdentityError"; } }

/** Identity registry owns manual records; accepted legacy entity UUIDs are projected from NarrativeEntityStore in place. */
export class NarrativeIdentityService {
  private readonly projectId: string;
  constructor(private readonly store: NarrativeIdentityStore, private readonly entities: NarrativeEntityStore, private readonly discovery: ProjectDiscoveryStore, private readonly snapshot: ProjectSnapshot, private readonly idGenerator: () => string = randomUUID, private readonly clock: () => string = () => new Date().toISOString()) {
    this.projectId = snapshot.metadata.projectId ?? `legacy-${createHash("sha256").update(snapshot.metadata.name).digest("hex").slice(0, 16)}`;
  }

  async listIdentities(query?: string): Promise<NarrativeIdentity[]> {
    const registry = await this.store.read(); const manual = registry.identities;
    const extraction = await this.entities.get(this.snapshot);
    if (extraction.status === "STALE") throw new NarrativeIdentityError("LEGACY_IDENTITIES_STALE", "Las identidades extraídas están desactualizadas y no se proyectaron.");
    const legacy = (extraction.extraction?.confirmedEntities ?? []).map((entity) => legacyProjection(entity, this.projectId));
    const ids = new Set(manual.map((item) => item.identityId));
    if (legacy.some((item) => ids.has(item.identityId))) throw new NarrativeIdentityError("LEGACY_IDENTITY_COLLISION", "Un UUID legacy tambiÃ©n aparece como identidad manual; se detuvo la proyecciÃ³n sin fusionar registros.");
    const all = [...manual, ...legacy]; const normalized = query?.trim().toLocaleLowerCase("es");
    return normalized ? all.filter((identity) => [identity.primaryName, ...identity.aliases, identity.description ?? ""].some((value) => value.toLocaleLowerCase("es").includes(normalized))) : all;
  }

  async getIdentity(identityId: string): Promise<NarrativeIdentity> {
    const registry = await this.store.read(); const manual = registry.identities.find((item) => item.identityId === identityId);
    const extraction = await this.entities.get(this.snapshot);
    if (extraction.status === "STALE") throw new NarrativeIdentityError("LEGACY_IDENTITIES_STALE", "Las identidades extraídas están desactualizadas y no se proyectaron.");
    const legacy = extraction.extraction?.confirmedEntities.find((item) => item.entityId === identityId);
    if (manual && legacy) throw new NarrativeIdentityError("LEGACY_IDENTITY_COLLISION", "El UUID coincide entre el registro nuevo y la proyecciÃ³n legacy.");
    if (manual) return manual; if (legacy) return legacyProjection(legacy, this.projectId);
    throw new NarrativeIdentityError("IDENTITY_NOT_FOUND", "La identidad no existe en este proyecto.");
  }

  async getIdentityRevisionToken(identityId: string): Promise<string> {
    return revisionToken(await this.getIdentity(identityId));
  }

  revisionTokenFor(identity: NarrativeIdentity): string {
    return revisionToken(identity);
  }


  async createManualIdentity(input: IdentityInput, idempotencyKey: string): Promise<NarrativeIdentity> {
    if (!idempotencyKey.trim()) throw new NarrativeIdentityError("IDEMPOTENCY_KEY_REQUIRED", "Se requiere una clave de idempotencia.");
    const data = NarrativeIdentityInputSchema.parse({
      ...input, aliases: unique(input.aliases ?? []), workIds: unique(input.workIds ?? []), provenance: unique(input.provenance ?? []), evidenceRefs: unique(input.evidenceRefs ?? []),
    });
    await this.assertWorks(data.workIds);
    const legacyIdentities = await this.entities.get(this.snapshot);
    if (legacyIdentities.status === "STALE") throw new NarrativeIdentityError("LEGACY_IDENTITIES_STALE", "Las identidades extraídas están desactualizadas; no se creó una identidad nueva.");
    const legacyIds = new Set(legacyIdentities.extraction?.confirmedEntities.map((entity) => entity.entityId) ?? []);
    const digest = payloadHash(data); const now = this.clock();
    return this.store.transact((registry) => {
      const previous = registry.idempotency.find((entry) => entry.key === idempotencyKey);
      if (previous) {
        if (previous.payloadHash !== digest) throw new NarrativeIdentityError("IDEMPOTENCY_CONFLICT", "La clave de idempotencia ya se utilizÃ³ con otro contenido.");
        const saved = registry.identities.find((item) => item.identityId === previous.identityId);
        if (!saved) throw new NarrativeIdentityError("INVALID_IDEMPOTENCY_STATE", "La clave guardada no referencia una identidad recuperable.");
        return saved;
      }
      const identityId = this.idGenerator();
      if (registry.identities.some((item) => item.identityId === identityId) || legacyIds.has(identityId)) throw new NarrativeIdentityError("IDENTITY_ID_CONFLICT", "El UUID generado ya identifica otro registro del proyecto.");
      const identity = NarrativeIdentitySchema.parse({ ...data, identityId, projectId: this.projectId, origin: "MANUAL", editorialStatus: "DRAFT", revision: 1, createdAt: now, updatedAt: now, sourceCandidateIds: [], mentionIds: [], history: [{ revision: 1, changedAt: now, actor: "USER", summary: "CreaciÃ³n manual" }] });
      registry.identities.push(identity); registry.idempotency.push({ key: idempotencyKey, payloadHash: digest, identityId: identity.identityId }); return identity;
    });
  }

  async updateIdentity(identityId: string, expectedRevision: string, patch: Partial<Pick<IdentityInput, "type" | "customTypeLabel" | "primaryName" | "aliases" | "description" | "workIds" | "provenance" | "evidenceRefs">>): Promise<NarrativeIdentity> {
    const now = this.clock();
    const current = await this.getIdentity(identityId);
    if (current.legacyEntityId) {
      if (revisionToken(current) !== expectedRevision) throw new NarrativeIdentityError("REVISION_CONFLICT", "La identidad cambiÃ³ desde la Ãºltima lectura.");
      if (patch.description !== undefined || patch.workIds !== undefined || patch.provenance !== undefined || patch.evidenceRefs !== undefined) throw new NarrativeIdentityError("LEGACY_FIELD_UNSUPPORTED", "El registro de entidades existente no admite estos campos; no se guardaron.");
      const next = NarrativeIdentitySchema.parse({ ...current, ...patch, ...(patch.aliases ? { aliases: unique(patch.aliases) } : {}) });
      if (patch.type) NarrativeEntityTypeSchema.parse(patch.type);
      try {
        await this.entities.updateConfirmedEntity(identityId, { ...(patch.primaryName ? { displayName: next.primaryName } : {}), ...(patch.type ? { type: patch.type as never } : {}), ...(patch.aliases ? { surfaceForms: unique([next.primaryName, ...next.aliases]) } : {}) });
      } catch (error) { throw new NarrativeIdentityError("LEGACY_IDENTITY_UPDATE_FAILED", error instanceof Error ? error.message : "No se pudo actualizar la entidad legacy."); }
      return this.getIdentity(identityId);
    }
    if (patch.workIds) await this.assertWorks(patch.workIds);
    return this.store.transact((registry) => {
      const identity = registry.identities.find((item) => item.identityId === identityId); if (!identity) throw new NarrativeIdentityError("IDENTITY_NOT_FOUND", "La identidad no existe.");
      if (String(identity.revision) !== expectedRevision) throw new NarrativeIdentityError("REVISION_CONFLICT", "La identidad cambiÃ³ desde la Ãºltima lectura.");
      const updated = NarrativeIdentitySchema.parse({ ...identity, ...patch, ...(patch.aliases ? { aliases: unique(patch.aliases) } : {}), ...(patch.workIds ? { workIds: unique(patch.workIds) } : {}), ...(patch.provenance ? { provenance: unique(patch.provenance) } : {}), ...(patch.evidenceRefs ? { evidenceRefs: unique(patch.evidenceRefs) } : {}), revision: identity.revision + 1, updatedAt: now, history: [...identity.history, { revision: identity.revision + 1, changedAt: now, actor: "USER", summary: "ActualizaciÃ³n manual" }] });
      registry.identities[registry.identities.indexOf(identity)] = updated; return updated;
    });
  }

  async listRelationshipTypes(): Promise<RelationshipTypeDefinition[]> {
    const registry = await this.store.read(); return this.allTypes(registry);
  }

  async getRelationshipType(typeId: string): Promise<RelationshipTypeDefinition> {
    const type = (await this.listRelationshipTypes()).find((item) => item.relationshipTypeId === typeId);
    if (!type) throw new NarrativeIdentityError("RELATIONSHIP_TYPE_NOT_FOUND", "El tipo no existe.");
    return type;
  }


  async createRelationshipType(input: RelationshipTypeInput): Promise<RelationshipTypeDefinition> {
    const parsed = RelationshipTypeInputSchema.parse({ ...input, compatibleIdentityTypes: unique(input.compatibleIdentityTypes ?? []), aliases: unique(input.aliases ?? []) });
    const now = this.clock(); return this.store.transact((registry) => {
      seedDefaults(registry, this.projectId, this.clock, (name) => this.idForDefault(name));
      const type = RelationshipTypeDefinitionSchema.parse({ ...parsed, relationshipTypeId: this.idGenerator(), projectId: this.projectId, status: "ACTIVE", origin: "USER", revision: 1, createdAt: now, updatedAt: now, history: [{ revision: 1, changedAt: now, actor: "USER", summary: "Tipo creado" }] });
      registry.relationshipTypes.push(type); validateInverse(type, this.allTypes(registry)); return type;
    });
  }

  async updateRelationshipType(typeId: string, expectedRevision: number, patch: Partial<RelationshipTypeInput>): Promise<RelationshipTypeDefinition> {
    const now = this.clock(); return this.store.transact((registry) => {
      seedDefaults(registry, this.projectId, this.clock, (name) => this.idForDefault(name));
      const type = registry.relationshipTypes.find((item) => item.relationshipTypeId === typeId); if (!type) throw new NarrativeIdentityError("RELATIONSHIP_TYPE_NOT_FOUND", "El tipo no existe.");
      if (type.revision !== expectedRevision) throw new NarrativeIdentityError("REVISION_CONFLICT", "El tipo cambiÃ³ desde la Ãºltima lectura.");
      const updated = RelationshipTypeDefinitionSchema.parse({ ...type, ...patch, ...(patch.compatibleIdentityTypes ? { compatibleIdentityTypes: unique(patch.compatibleIdentityTypes) } : {}), ...(patch.aliases ? { aliases: unique(patch.aliases) } : {}), revision: type.revision + 1, updatedAt: now, history: [...type.history, { revision: type.revision + 1, changedAt: now, actor: "USER", summary: "Tipo actualizado" }] });
      registry.relationshipTypes[registry.relationshipTypes.indexOf(type)] = updated; validateInverse(updated, this.allTypes(registry)); return updated;
    });
  }

  async archiveRelationshipType(typeId: string, expectedRevision: number): Promise<RelationshipTypeDefinition> {
    const now = this.clock(); return this.store.transact((registry) => {
      seedDefaults(registry, this.projectId, this.clock, (name) => this.idForDefault(name));
      const type = registry.relationshipTypes.find((item) => item.relationshipTypeId === typeId); if (!type) throw new NarrativeIdentityError("RELATIONSHIP_TYPE_NOT_FOUND", "El tipo no existe.");
      if (type.revision !== expectedRevision) throw new NarrativeIdentityError("REVISION_CONFLICT", "El tipo cambiÃ³ desde la Ãºltima lectura.");
      const archived = RelationshipTypeDefinitionSchema.parse({ ...type, status: "ARCHIVED", revision: type.revision + 1, updatedAt: now, history: [...type.history, { revision: type.revision + 1, changedAt: now, actor: "USER", summary: "Tipo archivado" }] });
      registry.relationshipTypes[registry.relationshipTypes.indexOf(type)] = archived; return archived;
    });
  }

  async createRelationship(input: RelationshipInput): Promise<NarrativeRelationship> {
    const { editorialStatus: _editorialStatus, ...relationshipInput } = input;
    const parsed = NarrativeRelationshipInputSchema.parse({ ...relationshipInput, workIds: unique(input.workIds ?? []), evidenceRefs: unique(input.evidenceRefs ?? []), provenance: unique(input.provenance ?? []), participants: input.participants });
    await this.assertWorks(parsed.workIds); const identities = await Promise.all(parsed.participants.map((p) => this.getIdentity(p.identityId))); const now = this.clock();
    return this.store.transact((registry) => {
      seedDefaults(registry, this.projectId, this.clock, (name) => this.idForDefault(name));
      const type = this.allTypes(registry).find((item) => item.relationshipTypeId === parsed.relationshipTypeId && item.status === "ACTIVE");
      if (!type) throw new NarrativeIdentityError("RELATIONSHIP_TYPE_UNAVAILABLE", "El tipo de relaciÃ³n no existe o estÃ¡ archivado.");
      if (type.directionality !== parsed.direction) throw new NarrativeIdentityError("RELATIONSHIP_DIRECTION_MISMATCH", "La direcciÃ³n no coincide con la definiciÃ³n del tipo.");
      for (const identity of identities) if (type.compatibleIdentityTypes.length && !type.compatibleIdentityTypes.includes(identity.type)) throw new NarrativeIdentityError("INCOMPATIBLE_IDENTITY_TYPE", `La identidad ${identity.primaryName} no es compatible con este tipo.`);
      const relationship = NarrativeRelationshipSchema.parse({ ...parsed, relationshipId: this.idGenerator(), projectId: this.projectId, origin: "MANUAL", editorialStatus: input.editorialStatus ?? "DRAFT", canonFactIds: [], revision: 1, createdAt: now, updatedAt: now, history: [{ revision: 1, changedAt: now, actor: "USER", summary: "Relación creada" }] });
      registry.relationships.push(relationship); return relationship;
    });
  }

  async listRelationships(identityId: string): Promise<NarrativeRelationship[]> {
    await this.getIdentity(identityId); const registry = await this.store.read(); return registry.relationships.filter((item) => item.participants.some((participant) => participant.identityId === identityId));
  }

  async getRelationship(relationshipId: string): Promise<NarrativeRelationship> {
    const relationship = (await this.store.read()).relationships.find((item) => item.relationshipId === relationshipId);
    if (!relationship) throw new NarrativeIdentityError("RELATIONSHIP_NOT_FOUND", "La relación no existe.");
    return relationship;
  }


  async updateRelationship(relationshipId: string, expectedRevision: number, patch: Partial<RelationshipInput>): Promise<NarrativeRelationship> {
    const before = await this.store.read(); const existing = before.relationships.find((item) => item.relationshipId === relationshipId);
    if (!existing) throw new NarrativeIdentityError("RELATIONSHIP_NOT_FOUND", "La relación no existe.");
    const participantIds = patch.participants?.map((p) => p.identityId) ?? existing.participants.map((p) => p.identityId);
    const resolvedIdentities = new Map((await Promise.all(participantIds.map((id) => this.getIdentity(id)))).map((identity) => [identity.identityId, identity]));
    const now = this.clock(); if (patch.workIds) await this.assertWorks(patch.workIds);
    return this.store.transact((registry) => {
      const relationship = registry.relationships.find((item) => item.relationshipId === relationshipId); if (!relationship) throw new NarrativeIdentityError("RELATIONSHIP_NOT_FOUND", "La relaciÃ³n no existe.");
      if (relationship.revision !== expectedRevision) throw new NarrativeIdentityError("REVISION_CONFLICT", "La relaciÃ³n cambiÃ³ desde la Ãºltima lectura.");
      const updated = NarrativeRelationshipSchema.parse({ ...relationship, ...patch, ...(patch.workIds ? { workIds: unique(patch.workIds) } : {}), ...(patch.evidenceRefs ? { evidenceRefs: unique(patch.evidenceRefs) } : {}), ...(patch.provenance ? { provenance: unique(patch.provenance) } : {}), revision: relationship.revision + 1, updatedAt: now, history: [...relationship.history, { revision: relationship.revision + 1, changedAt: now, actor: "USER", summary: "Relación actualizada" }] });
      const type = this.allTypes(registry).find((item) => item.relationshipTypeId === updated.relationshipTypeId && item.status === "ACTIVE");
      if (!type || type.directionality !== updated.direction) throw new NarrativeIdentityError("RELATIONSHIP_TYPE_UNAVAILABLE", "El tipo activo debe admitir la direcciÃ³n de esta relaciÃ³n.");
      const identities = updated.participants.map((p) => resolvedIdentities.get(p.identityId));
      if (identities.some((identity) => !identity) || identities.some((identity) => type.compatibleIdentityTypes.length && !type.compatibleIdentityTypes.includes(identity!.type))) throw new NarrativeIdentityError("INCOMPATIBLE_IDENTITY_TYPE", "Los participantes no son compatibles con el tipo.");
      registry.relationships[registry.relationships.indexOf(relationship)] = updated; return updated;
    });
  }

  private async assertWorks(workIds: string[]): Promise<void> {
    if (!workIds.length) return; const result = await this.discovery.get(this.snapshot);
    if (result.status === "STALE") throw new NarrativeIdentityError("WORKS_STALE", "Las obras confirmadas están desactualizadas.");
    const known = new Set(result.discovery?.reviewedWorks?.map((work) => work.workId) ?? []);
    if (workIds.some((id) => !known.has(id))) throw new NarrativeIdentityError("WORK_NOT_FOUND", "Cada obra debe existir en este proyecto.");
  }
  private allTypes(registry: NarrativeIdentityRegistry): RelationshipTypeDefinition[] {
    const saved = new Map(registry.relationshipTypes.map((item) => [item.relationshipTypeId, item]));
    const defaults = defaultTypeDefinitions(this.projectId, this.clock, (name) => this.idForDefault(name));
    const seedIds = new Set(defaults.map((item) => item.relationshipTypeId));
    return [...defaults.map((item) => saved.get(item.relationshipTypeId) ?? item), ...registry.relationshipTypes.filter((item) => !seedIds.has(item.relationshipTypeId))];
  }
  private idForDefault(name: string): string {
    const hex = createHash("sha256").update(this.projectId + ":" + name).digest("hex").slice(0, 32);
    return hex.slice(0, 8) + "-" + hex.slice(8, 12) + "-5" + hex.slice(13, 16) + "-a" + hex.slice(17, 20) + "-" + hex.slice(20, 32);
  }
}

function legacyProjection(entity: { entityId: string; displayName: string; type: string; surfaceForms?: string[] | undefined; origin: "EXTRACTED" | "USER_CREATED"; candidateId: string; mentionIds: string[]; createdAt: string; workIds?: string[] | undefined }, projectId: string): NarrativeIdentity {
  const aliases = unique((entity.surfaceForms ?? []).filter((value) => value !== entity.displayName)); const at = entity.createdAt;
  return NarrativeIdentitySchema.parse({ identityId: entity.entityId, legacyEntityId: entity.entityId, projectId, type: entity.type, primaryName: entity.displayName, aliases, workIds: entity.workIds ?? [], origin: entity.origin === "EXTRACTED" ? "EXTRACTED" : "MANUAL", editorialStatus: "REVIEWED", provenance: ["NarrativeEntityStore"], evidenceRefs: [], sourceCandidateIds: [entity.candidateId], mentionIds: entity.mentionIds, revision: 1, createdAt: at, updatedAt: at, history: [{ revision: 1, changedAt: at, actor: "USER", summary: "ProyecciÃ³n de identidad legacy (sin duplicar persistencia)" }] });
}
function revisionToken(identity: NarrativeIdentity): string { return payloadHash({ identityId: identity.identityId, primaryName: identity.primaryName, type: identity.type, aliases: identity.aliases, updatedAt: identity.updatedAt }); }
function unique(values: string[]): string[] { return [...new Set(values.map((value) => value.trim()).filter(Boolean))]; }
function seedDefaults(registry: NarrativeIdentityRegistry, projectId: string, clock: () => string, idFor: (name: string) => string): void {
  const existing = new Set(registry.relationshipTypes.map((item) => item.relationshipTypeId));
  for (const type of defaultTypeDefinitions(projectId, clock, idFor)) if (!existing.has(type.relationshipTypeId)) registry.relationshipTypes.push(type);
}
function defaultTypeDefinitions(projectId: string, clock: () => string, idFor: (name: string) => string): RelationshipTypeDefinition[] {
  const now = clock(); return DEFAULT_RELATIONSHIP_TYPES.map((seed) => RelationshipTypeDefinitionSchema.parse({ ...seed, relationshipTypeId: idFor(seed.name), projectId, status: "ACTIVE", origin: "SYSTEM", revision: 1, createdAt: now, updatedAt: now, history: [{ revision: 1, changedAt: now, actor: "USER", summary: "Tipo predeterminado" }] }));
}
function validateInverse(type: RelationshipTypeDefinition, all: RelationshipTypeDefinition[]): void {
  if (!type.inverseTypeId) return;
  const inverse = all.find((item) => item.relationshipTypeId === type.inverseTypeId);
  if (!inverse || inverse.relationshipTypeId === type.relationshipTypeId) throw new NarrativeIdentityError("INVALID_INVERSE_TYPE", "Una inversa debe existir y declarar correspondencia recÃ­proca explÃ­cita.");
  if (type.directionality !== "DIRECTED" || inverse.directionality !== "DIRECTED") throw new NarrativeIdentityError("INVALID_INVERSE_TYPE", "SÃ³lo tipos dirigidos pueden declarar una inversa.");
}





import { mkdtemp, readFile, writeFile, stat } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { openLocalProject } from "../packages/core/src/infrastructure/open-local-project.js";
import { makeFixtureCopy, removeFixtureCopy } from "./helpers.js";

const roots: string[] = [];
afterEach(async () => Promise.all(roots.splice(0).map(removeFixtureCopy)));
let sequence = 0;
const ids = () => `00000000-0000-4000-8000-${String(++sequence).padStart(12, "0")}`;

describe("HITO 2B.2A narrative identities Core", () => {
  it("creates manual identities without textual provenance, retries idempotently, and reopens stable UUIDs", async () => {
    const root = await makeFixtureCopy(process.cwd()); roots.push(root); sequence = 0;
    const first = await openLocalProject(root, { mode: "READ_WRITE", idGenerator: ids, clock: () => "2026-10-19T10:00:00.000Z" });
    let identityId = "";
    try {
      const input = { type: "CHARACTER", primaryName: "Identidad sin fuente" };
      const created = await first.narrativeIdentities.createManualIdentity(input, "manual-1"); identityId = created.identityId;
      expect(created).toMatchObject({ origin: "MANUAL", editorialStatus: "DRAFT", workIds: [], provenance: [], evidenceRefs: [], sourceCandidateIds: [], mentionIds: [] });
      expect(await first.narrativeIdentities.createManualIdentity(input, "manual-1")).toEqual(created);
      expect(JSON.parse(await readFile(path.join(root, ".studio/narrative-identities/registry.json"), "utf8")).revision).toBe(1);
      expect((await first.narrativeIdentities.listRelationshipTypes())).toHaveLength(3);
      await expect(first.narrativeIdentities.createManualIdentity({ ...input, primaryName: "Otro" }, "manual-1")).rejects.toMatchObject({ code: "IDEMPOTENCY_CONFLICT" });
      const updated = await first.narrativeIdentities.updateIdentity(created.identityId, "1", { primaryName: "Nombre revisado" });
      expect(updated).toMatchObject({ revision: 2, primaryName: "Nombre revisado", editorialStatus: "DRAFT" });
      await expect(first.narrativeIdentities.updateIdentity(created.identityId, "1", { primaryName: "Conflicto" })).rejects.toMatchObject({ code: "REVISION_CONFLICT" });
      await expect(stat(path.join(root, ".studio/narrative-canon/review.json"))).rejects.toMatchObject({ code: "ENOENT" });
    } finally { await first.close(); }
    const reopened = await openLocalProject(root, { mode: "READ_ONLY" });
    try { expect((await reopened.narrativeIdentities.getIdentity(identityId))).toMatchObject({ identityId, primaryName: "Nombre revisado", revision: 2 }); }
    finally { await reopened.close(); }
  });

  it("keeps custom relationship types configurable, archives without removing history, and supports temporal multiple links", async () => {
    const root = await makeFixtureCopy(process.cwd()); roots.push(root); sequence = 0;
    const session = await openLocalProject(root, { mode: "READ_WRITE", idGenerator: ids, clock: () => "2026-10-19T10:00:00.000Z" });
    try {
      const a = await session.narrativeIdentities.createManualIdentity({ type: "CHARACTER", primaryName: "A" }, "a");
      const b = await session.narrativeIdentities.createManualIdentity({ type: "CHARACTER", primaryName: "B" }, "b");
      const type = await session.narrativeIdentities.createRelationshipType({ name: "Protector secreto", category: "SOCIAL", compatibleIdentityTypes: ["CHARACTER"], directionality: "DIRECTED" });
      const inverseType = await session.narrativeIdentities.createRelationshipType({ name: "Protegido por", category: "SOCIAL", compatibleIdentityTypes: ["CHARACTER"], directionality: "DIRECTED" });
      expect((await session.narrativeIdentities.updateRelationshipType(type.relationshipTypeId, type.revision, { inverseTypeId: inverseType.relationshipTypeId })).inverseTypeId).toBe(inverseType.relationshipTypeId);
      const relation = await session.narrativeIdentities.createRelationship({ relationshipTypeId: type.relationshipTypeId, direction: "DIRECTED", participants: [{ identityId: a.identityId, role: "Protector" }, { identityId: b.identityId, role: "Protegido" }], period: { label: "Antes del viaje" }, editorialStatus: "ACCEPTED_EDITORIALLY" });
      const second = await session.narrativeIdentities.createRelationship({ relationshipTypeId: type.relationshipTypeId, direction: "DIRECTED", participants: [{ identityId: a.identityId, role: "Aliado" }, { identityId: b.identityId, role: "Testigo" }], period: { start: "después" } });
      expect(relation.relationshipId).not.toBe(second.relationshipId);
      expect(relation).toMatchObject({ editorialStatus: "ACCEPTED_EDITORIALLY", canonFactIds: [], period: { label: "Antes del viaje" } });
      const location = await session.narrativeIdentities.createManualIdentity({ type: "LOCATION", primaryName: "Lugar" }, "location");
      await expect(session.narrativeIdentities.createRelationship({ relationshipTypeId: type.relationshipTypeId, direction: "DIRECTED", participants: [{ identityId: a.identityId, role: "A" }, { identityId: location.identityId, role: "B" }] })).rejects.toMatchObject({ code: "INCOMPATIBLE_IDENTITY_TYPE" });
      const archived = await session.narrativeIdentities.archiveRelationshipType(type.relationshipTypeId, type.revision + 1);
      expect(archived.status).toBe("ARCHIVED");
      expect(await session.narrativeIdentities.listRelationships(a.identityId)).toHaveLength(2);
      await expect(session.narrativeIdentities.createRelationship({ relationshipTypeId: type.relationshipTypeId, direction: "DIRECTED", participants: [{ identityId: a.identityId, role: "A" }, { identityId: b.identityId, role: "B" }] })).rejects.toMatchObject({ code: "RELATIONSHIP_TYPE_UNAVAILABLE" });
      await expect(session.narrativeIdentities.updateRelationship(relation.relationshipId, 0, { description: "stale" })).rejects.toMatchObject({ code: "REVISION_CONFLICT" });
    } finally { await session.close(); }
    const registry = JSON.parse(await readFile(path.join(root, ".studio/narrative-identities/registry.json"), "utf8")) as { relationships: unknown[] };
    expect(registry.relationships).toHaveLength(2);
  });

  it("validates participants and types and leaves no write from READ_ONLY", async () => {
    const root = await makeFixtureCopy(process.cwd()); roots.push(root); sequence = 0;
    const reader = await openLocalProject(root, { mode: "READ_ONLY", idGenerator: ids });
    try {
      await expect(reader.narrativeIdentities.createManualIdentity({ type: "CHARACTER", primaryName: "No guardar" }, "ro")).rejects.toMatchObject({ code: "READ_ONLY" });
      await expect(reader.narrativeIdentities.createRelationship({ relationshipTypeId: ids(), direction: "DIRECTED", participants: [{ identityId: ids(), role: "x" }, { identityId: ids(), role: "y" }] })).rejects.toMatchObject({ code: "IDENTITY_NOT_FOUND" });
    } finally { await reader.close(); }
    await expect(stat(path.join(root, ".studio/narrative-identities"))).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("allows an optional identity association with multiple confirmed works in the same project", async () => {
    const root = await makeFixtureCopy(process.cwd()); roots.push(root); const sourceRoot = await mkdtemp(path.join(os.tmpdir(), "vertoria-identity-works-")); roots.push(sourceRoot); sequence = 0;
    const paths = ["one-a.txt", "one-b.txt", "two-a.txt", "two-b.txt"].map((name, index) => path.join(sourceRoot, name));
    for (const [index, file] of paths.entries()) await writeFile(file, `Text source ${index + 1}.`, "utf8");
    const session = await openLocalProject(root, { mode: "READ_WRITE", idGenerator: ids });
    try {
      const sources = [];
      for (const file of paths) { const imported = await session.sources.importLocal(file); await session.sources.normalize(imported.source.sourceId); sources.push(imported.source.sourceId); }
      await session.discovery.run(session.snapshot);
      const first = await session.discovery.confirmWork({ title: "Work One", sourceIds: sources.slice(0, 2), divisionCandidateIds: [] });
      const second = await session.discovery.confirmWork({ title: "Work Two", sourceIds: sources.slice(2), divisionCandidateIds: [] });
      const workIds = [first.reviewedWorks![0]!.workId, second.reviewedWorks![1]!.workId];
      const identity = await session.narrativeIdentities.createManualIdentity({ type: "CUSTOM", customTypeLabel: "Concepto propio", primaryName: "Conjunto compartido", workIds }, "works");
      expect(identity.workIds).toEqual(workIds);
    } finally { await session.close(); }
  });

  it("preserves an invalid registry without replacing it", async () => {
    const root = await makeFixtureCopy(process.cwd()); roots.push(root);
    const directory = path.join(root, ".studio/narrative-identities"); await (await import("node:fs/promises")).mkdir(directory, { recursive: true });
    const target = path.join(directory, "registry.json"); const invalid = "{broken registry"; await writeFile(target, invalid, "utf8");
    const session = await openLocalProject(root, { mode: "READ_ONLY" });
    try { await expect(session.narrativeIdentities.listIdentities()).rejects.toMatchObject({ code: "INVALID_IDENTITY_REGISTRY" }); }
    finally { await session.close(); }
    expect(await readFile(target, "utf8")).toBe(invalid);
  });

  it("projects accepted legacy UUIDs in place without importing or copying them", async () => {
    const root = await makeFixtureCopy(process.cwd()); roots.push(root); const sourceRoot = await mkdtemp(path.join(os.tmpdir(), "vertoria-identity-legacy-")); roots.push(sourceRoot);
    const sourcePath = path.join(sourceRoot, "legacy.txt"); await writeFile(sourcePath, "Rowan Ashbourne abrió la puerta. Rowan esperó.", "utf8");
    const session = await openLocalProject(root, { mode: "READ_WRITE" }); let entityId = "";
    try {
      const source = await session.sources.importLocal(sourcePath); await session.sources.normalize(source.source.sourceId); await session.discovery.run(session.snapshot);
      const extraction = await session.entities.extract(session.snapshot); const candidate = extraction.candidates.find((item) => item.nameCandidate === "Rowan Ashbourne")!;
      entityId = (await session.entities.review(candidate.candidateId, "ACCEPTED")).confirmedEntities[0]!.entityId;
      const projected = await session.narrativeIdentities.getIdentity(entityId);
      expect(projected).toMatchObject({ identityId: entityId, legacyEntityId: entityId, editorialStatus: "REVIEWED" });
      expect((await session.narrativeIdentities.listIdentities()).filter((item) => item.identityId === entityId)).toHaveLength(1);
    } finally { await session.close(); }
    await expect(stat(path.join(root, ".studio/narrative-identities"))).rejects.toMatchObject({ code: "ENOENT" });
    const legacyState = JSON.parse(await readFile(path.join(root, ".studio/entity-reviews/latest.json"), "utf8")) as { entities: Record<string, unknown> };
    expect(Object.hasOwn(legacyState.entities, entityId)).toBe(true);
  });
});

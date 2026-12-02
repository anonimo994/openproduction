import { afterEach, describe, expect, it, vi } from "vitest";
import { existsSync } from "node:fs";
import { mkdtemp, writeFile, readFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { VertoriaApplicationApi, type ApiResponse } from "../apps/server/src/application-api.js";
import { openLocalProject } from "../packages/core/src/infrastructure/open-local-project.js";
import { NarrativeEntityStore } from "../packages/core/src/infrastructure/narrative-entity-store.js";
import { makeFixtureCopy, removeFixtureCopy } from "./helpers.js";

const token = "narrative-identity-api-test-token";
const roots: string[] = [];
const instances: VertoriaApplicationApi[] = [];
const api = () => { const instance = new VertoriaApplicationApi({ token, recentProjectsStore: { record: async () => undefined, list: async () => [], remove: async () => false, last: async () => null } }); instances.push(instance); return instance; };
const request = (instance: VertoriaApplicationApi, method: string, url: string, body?: unknown) => instance.handle({ method, url, headers: { host: "localhost", "x-vertoria-token": token }, ...(body === undefined ? {} : { body }) });
const data = <T,>(response: ApiResponse) => (response.body as { data: T }).data;
async function open(instance: VertoriaApplicationApi, root: string, mode: "READ_ONLY" | "READ_WRITE") { const response = await request(instance, "POST", "/api/v1/projects/open", { projectRoot: root, mode }); expect(response.statusCode, JSON.stringify(response.body)).toBe(201); return data<{ session_id: string }>(response).session_id; }
afterEach(async () => { vi.restoreAllMocks(); await Promise.all(instances.splice(0).map((instance) => instance.close())); await Promise.all(roots.splice(0).map(removeFixtureCopy)); });

describe("Narrative identity API integration", () => {
  it("persists explicit genealogy metadata, inverse declarations and custom classifications without writes in READ_ONLY", async () => {
    const root=await makeFixtureCopy();roots.push(root);const instance=api();let session=await open(instance,root,"READ_WRITE");let base=`/api/v1/projects/${session}`;
    const symmetricParentage=await request(instance,"POST",`${base}/narrative-relationship-types`,{name:"Invalid parentage direction",category:"CUSTOM",compatibleIdentityTypes:[],directionality:"SYMMETRIC",genealogySemantics:{kind:"PARENTAGE",sourceRole:"PARENT"},aliases:[]});expect(symmetricParentage.statusCode).toBe(400);
    const roleOnSibling=await request(instance,"POST",`${base}/narrative-relationship-types`,{name:"Invalid sibling role",category:"CUSTOM",compatibleIdentityTypes:[],directionality:"DIRECTED",genealogySemantics:{kind:"SIBLING",sourceRole:"PARENT"},aliases:[]});expect(roleOnSibling.statusCode).toBe(400);
    const createIdentity=async(key:string,name:string)=>data<{identityId:string}>(await request(instance,"POST",`${base}/narrative-identities`,{idempotencyKey:key,type:"CHARACTER",primaryName:name,aliases:[],workIds:[],provenance:[],evidenceRefs:[]}));
    const parent=await createIdentity("genealogy-parent","Parent A"),child=await createIdentity("genealogy-child","Child B"),sibling=await createIdentity("genealogy-sibling","Sibling C");
    const parentType=data<{relationshipTypeId:string;revision:number}>(await request(instance,"POST",`${base}/narrative-relationship-types`,{name:"Progenitor de",category:"CUSTOM",compatibleIdentityTypes:[],directionality:"DIRECTED",genealogySemantics:{kind:"PARENTAGE",sourceRole:"PARENT"},aliases:[]}));
    const childType=data<{relationshipTypeId:string;revision:number}>(await request(instance,"POST",`${base}/narrative-relationship-types`,{name:"Hijo de",category:"CUSTOM",compatibleIdentityTypes:[],directionality:"DIRECTED",inverseTypeId:parentType.relationshipTypeId,genealogySemantics:{kind:"PARENTAGE",sourceRole:"CHILD"},aliases:[]}));
    expect((await request(instance,"PATCH",`${base}/narrative-relationship-types/${parentType.relationshipTypeId}`,{expectedRevision:parentType.revision,patch:{inverseTypeId:childType.relationshipTypeId}})).statusCode).toBe(200);
    const siblingType=data<{relationshipTypeId:string;revision:number}>(await request(instance,"POST",`${base}/narrative-relationship-types`,{name:"VÃ­nculo de infancia",category:"CUSTOM",compatibleIdentityTypes:[],directionality:"SYMMETRIC",aliases:[]}));
    expect((await request(instance,"PATCH",`${base}/narrative-relationship-types/${siblingType.relationshipTypeId}`,{expectedRevision:siblingType.revision,patch:{genealogySemantics:{kind:"SIBLING"}}})).statusCode).toBe(200);
    const relation=await request(instance,"POST",`${base}/narrative-relationships`,{relationshipTypeId:parentType.relationshipTypeId,direction:"DIRECTED",participants:[{identityId:parent.identityId,role:"Progenitor"},{identityId:child.identityId,role:"Hijo"}],workIds:[],period:{label:"Etapa 1"},evidenceRefs:[],provenance:[]});expect(relation.statusCode).toBe(201);
    const siblingRelation=await request(instance,"POST",`${base}/narrative-relationships`,{relationshipTypeId:siblingType.relationshipTypeId,direction:"SYMMETRIC",participants:[{identityId:child.identityId,role:"Hermana"},{identityId:sibling.identityId,role:"Hermano"}],workIds:[],evidenceRefs:[],provenance:[]});expect(siblingRelation.statusCode).toBe(201);
    await request(instance,"DELETE",`${base}`);session=await open(instance,root,"READ_ONLY");base=`/api/v1/projects/${session}`;
    const reopenedTypes=data<{relationshipTypeId:string;genealogySemantics?:unknown;inverseTypeId?:string}[]>(await request(instance,"GET",`${base}/narrative-relationship-types`));
    expect(reopenedTypes.find((item)=>item.relationshipTypeId===parentType.relationshipTypeId)).toMatchObject({genealogySemantics:{kind:"PARENTAGE",sourceRole:"PARENT"},inverseTypeId:childType.relationshipTypeId});
    expect(reopenedTypes.find((item)=>item.relationshipTypeId===siblingType.relationshipTypeId)?.genealogySemantics).toEqual({kind:"SIBLING"});
    const reopenedRelations=data<{relationshipTypeId:string;period?:{label?:string}}[]>(await request(instance,"GET",`${base}/narrative-identities/${child.identityId}/relationships`));expect(reopenedRelations).toHaveLength(2);expect(reopenedRelations.find((item)=>item.relationshipTypeId===parentType.relationshipTypeId)?.period?.label).toBe("Etapa 1");
    expect((await request(instance,"PATCH",`${base}/narrative-relationship-types/${siblingType.relationshipTypeId}`,{expectedRevision:2,patch:{genealogySemantics:{kind:"PARTNERSHIP"}}})).statusCode).toBe(403);
    expect(existsSync(path.join(root,".studio","narrative-canon","review.json"))).toBe(false);
  });

  it("serves a fixture neighborhood with custom archived, directed, symmetric, parallel and empty relationships in READ_ONLY", async () => {
    const root=await makeFixtureCopy(); roots.push(root); const instance=api(); let session=await open(instance,root,"READ_WRITE"); let base=`/api/v1/projects/${session}`;
    const createIdentity=async(key:string,name:string)=>data<{identityId:string}>(await request(instance,"POST",`${base}/narrative-identities`,{idempotencyKey:key,type:"LOCATION",primaryName:name,aliases:[],workIds:[],provenance:[],evidenceRefs:[]}));
    const a=await createIdentity("graph-a","Lugar A"), b=await createIdentity("graph-b","OrganizaciÃ³n B"), isolated=await createIdentity("graph-isolated","Objeto sin vÃ­nculos");
    const symmetricType=data<{relationshipTypeId:string;revision:number}>(await request(instance,"POST",`${base}/narrative-relationship-types`,{name:"Protector secreto",description:"Tipo personalizado de fixture",category:"CUSTOM",compatibleIdentityTypes:[],directionality:"SYMMETRIC",aliases:[]}));
    const directedType=data<{relationshipTypeId:string}>(await request(instance,"POST",`${base}/narrative-relationship-types`,{name:"Custodia temporal",category:"CUSTOM",compatibleIdentityTypes:[],directionality:"DIRECTED",aliases:[]}));
    const symmetric=data<{relationshipId:string}>(await request(instance,"POST",`${base}/narrative-relationships`,{relationshipTypeId:symmetricType.relationshipTypeId,direction:"SYMMETRIC",participants:[{identityId:a.identityId,role:"Protegido"},{identityId:b.identityId,role:"Protector"}],workIds:[],description:"VÃ­nculo simÃ©trico guardado",period:{label:"Periodo uno"},evidenceRefs:[],provenance:[]}));
    const directed=data<{relationshipId:string}>(await request(instance,"POST",`${base}/narrative-relationships`,{relationshipTypeId:directedType.relationshipTypeId,direction:"DIRECTED",participants:[{identityId:b.identityId,role:"Responsable"},{identityId:a.identityId,role:"Custodiado"}],workIds:[],description:"DirecciÃ³n de participantes conservada",evidenceRefs:[],provenance:[]}));
    expect((await request(instance,"POST",`${base}/narrative-relationship-types/${symmetricType.relationshipTypeId}/archive`,{expectedRevision:symmetricType.revision})).statusCode).toBe(200);
    const beforeClose=data<{relationshipId:string}[]>(await request(instance,"GET",`${base}/narrative-identities/${a.identityId}/relationships`));
    expect(beforeClose.map((item)=>item.relationshipId)).toEqual(expect.arrayContaining([symmetric.relationshipId,directed.relationshipId]));
    expect(data<unknown[]>(await request(instance,"GET",`${base}/narrative-identities/${isolated.identityId}/relationships`))).toEqual([]);
    await request(instance,"DELETE",`/api/v1/projects/${session}`); session=await open(instance,root,"READ_ONLY"); base=`/api/v1/projects/${session}`;
    const relationships=data<{relationshipId:string;direction:string;relationshipTypeId:string}[]>(await request(instance,"GET",`${base}/narrative-identities/${a.identityId}/relationships`));
    expect(relationships).toHaveLength(2);
    expect(relationships.find((item)=>item.relationshipId===directed.relationshipId)?.direction).toBe("DIRECTED");
    expect(relationships.find((item)=>item.relationshipId===symmetric.relationshipId)?.direction).toBe("SYMMETRIC");
    const types=data<{relationshipTypeId:string;name:string;status:string}[]>(await request(instance,"GET",`${base}/narrative-relationship-types`));
    expect(types.find((item)=>item.relationshipTypeId===symmetricType.relationshipTypeId)).toMatchObject({name:"Protector secreto",status:"ARCHIVED"});
    expect((await request(instance,"POST",`${base}/narrative-relationships`,{relationshipTypeId:directedType.relationshipTypeId,direction:"DIRECTED",participants:[{identityId:a.identityId,role:"A"},{identityId:b.identityId,role:"B"}],workIds:[],evidenceRefs:[],provenance:[]})).statusCode).toBe(403);
    expect(existsSync(path.join(root,".studio","narrative-canon","review.json"))).toBe(false);
  });

  it("loads relationship revision metadata on demand and preserves it across fixture reopen in READ_ONLY", async () => {
    const root=await makeFixtureCopy(); roots.push(root); const instance=api(); let session=await open(instance,root,"READ_WRITE"); let base=`/api/v1/projects/${session}`;
    const makeIdentity=async(key:string,name:string)=>data<{identityId:string}>(await request(instance,"POST",`${base}/narrative-identities`,{idempotencyKey:key,type:"CHARACTER",primaryName:name,aliases:[],workIds:[],provenance:[],evidenceRefs:[]}));
    const a=await makeIdentity("history-a","Persona A"), b=await makeIdentity("history-b","Persona B");
    const type=data<{relationshipTypeId:string}>(await request(instance,"POST",`${base}/narrative-relationship-types`,{name:"Vínculo temporal",category:"SOCIAL",compatibleIdentityTypes:[],directionality:"SYMMETRIC",aliases:[]}));
    const createdResponse=await request(instance,"POST",`${base}/narrative-relationships`,{relationshipTypeId:type.relationshipTypeId,direction:"SYMMETRIC",participants:[{identityId:a.identityId,role:"A"},{identityId:b.identityId,role:"B"}],workIds:[],description:"Descripción inicial",evidenceRefs:[],provenance:["Fixture de prueba"]});
    expect(createdResponse.statusCode).toBe(201); const created=data<{relationshipId:string;revision:number}>(createdResponse);
    const canonBefore=await request(instance,"GET",`${base}/narrative-facts`);
    const listResponse=await request(instance,"GET",`${base}/narrative-identities/${a.identityId}/relationships`); const listed=data<Record<string,unknown>[]>(listResponse);
    expect(listed[0]).not.toHaveProperty("history");
    const updateResponse=await request(instance,"PATCH",`${base}/narrative-relationships/${created.relationshipId}`,{expectedRevision:created.revision,patch:{description:"Descripción actualizada"}});
    expect(updateResponse.statusCode).toBe(200);
    let detail=data<{relationshipId:string;revision:number;history:{revision:number;changedAt:string;actor:string;summary:string}[];description?:string}>(await request(instance,"GET",`${base}/narrative-relationships/${created.relationshipId}`));
    expect(detail).toMatchObject({relationshipId:created.relationshipId,revision:2,description:"Descripción actualizada"});
    expect(detail.history.map((item)=>item.revision)).toEqual([1,2]); expect(detail.history.every((item)=>item.actor==="USER"&&item.changedAt&&item.summary)).toBe(true);
    await request(instance,"DELETE",`/api/v1/projects/${session}`); session=await open(instance,root,"READ_ONLY"); base=`/api/v1/projects/${session}`;
    detail=data(await request(instance,"GET",`${base}/narrative-relationships/${created.relationshipId}`));
    expect(detail.history.map((item:any)=>item.revision)).toEqual([1,2]);
    expect((await request(instance,"PATCH",`${base}/narrative-relationships/${created.relationshipId}`,{expectedRevision:2,patch:{description:"No guardar"}})).statusCode).toBe(403);
    expect((await request(instance,"GET",`${base}/narrative-identities/${a.identityId}/relationships`)).body).not.toMatchObject({data:[expect.objectContaining({history:expect.anything()})]});
    expect((await request(instance,"GET",`${base}/narrative-facts`)).body.data).toEqual(canonBefore.body.data);
  });

  it("creates, searches, updates, relates and reopens manual identities with revision and project safeguards", async () => {
    const root = await makeFixtureCopy(); roots.push(root); const instance = api(); let session = await open(instance, root, "READ_WRITE");
    const base = `/api/v1/projects/${session}`;
    const firstResponse = await request(instance, "POST", `${base}/narrative-identities`, { idempotencyKey: "person-a", type: "CHARACTER", primaryName: "Personaje A", aliases: ["A"], workIds: [], provenance: [], evidenceRefs: [] });
    expect(firstResponse.statusCode).toBe(201); const a = data<{ identityId: string; revisionTag: string; primaryName: string }>(firstResponse); expect(a.primaryName).toBe("Personaje A");
    const bResponse = await request(instance, "POST", `${base}/narrative-identities`, { idempotencyKey: "person-b", type: "CHARACTER", primaryName: "Personaje B", aliases: [], workIds: [], provenance: [], evidenceRefs: [] }); expect(bResponse.statusCode).toBe(201); const b = data<{ identityId: string }>(bResponse);
    const search = await request(instance, "GET", `${base}/narrative-identities?q=${encodeURIComponent("personaje a")}`); expect(search.statusCode).toBe(200); expect(data<{ identityId: string }[]>(search).map((item) => item.identityId)).toEqual([a.identityId]);
    const updatedResponse = await request(instance, "PATCH", `${base}/narrative-identities/${a.identityId}`, { expectedRevision: a.revisionTag, patch: { primaryName: "Personaje A revisado" } }); expect(updatedResponse.statusCode).toBe(200); const updated = data<{ revisionTag: string }>(updatedResponse); expect(updated.revisionTag).not.toBe(a.revisionTag);
    const conflict = await request(instance, "PATCH", `${base}/narrative-identities/${a.identityId}`, { expectedRevision: a.revisionTag, patch: { primaryName: "Conflicto" } }); expect(conflict.statusCode).toBe(409);
    const customTypeResponse = await request(instance, "POST", `${base}/narrative-relationship-types`, { name: "Amigo de la infancia", description: "VÃ­nculo de prueba", category: "SOCIAL", compatibleIdentityTypes: ["CHARACTER"], directionality: "SYMMETRIC", aliases: [] }); expect(customTypeResponse.statusCode).toBe(201); const type = data<{ relationshipTypeId: string; revision: number }>(customTypeResponse);
    const relationResponse = await request(instance, "POST", `${base}/narrative-relationships`, { relationshipTypeId: type.relationshipTypeId, direction: "SYMMETRIC", participants: [{ identityId: a.identityId, role: "Amiga" }, { identityId: b.identityId, role: "Amigo" }], workIds: [], description: "Se conocen desde la infancia", period: { label: "Infancia" }, evidenceRefs: [], provenance: [] }); expect(relationResponse.statusCode).toBe(201); const relation = data<{ relationshipId: string }>(relationResponse);
    expect(data<{ relationshipId: string }[]>(await request(instance, "GET", `${base}/narrative-identities/${b.identityId}/relationships`)).map((item) => item.relationshipId)).toContain(relation.relationshipId);
    expect((await request(instance, "GET", `${base}/narrative-relationships/${relation.relationshipId}`)).statusCode).toBe(200);
    expect((await request(instance, "POST", `${base}/narrative-relationships`, { relationshipTypeId: type.relationshipTypeId, direction: "SYMMETRIC", participants: [{ identityId: a.identityId, role: "a" }, { identityId: "123e4567-e89b-42d3-a456-426614174000", role: "missing" }], workIds: [], evidenceRefs: [], provenance: [] })).statusCode).toBe(404);
    expect(existsSync(path.join(root, ".studio", "narrative-canon", "review.json"))).toBe(false);
    await request(instance, "DELETE", `/api/v1/projects/${session}`); session = await open(instance, root, "READ_ONLY"); const reopenedBase = `/api/v1/projects/${session}`;
    expect(data<{ primaryName: string }>(await request(instance, "GET", `${reopenedBase}/narrative-identities/${a.identityId}`)).primaryName).toBe("Personaje A revisado");
    const rejected = await request(instance, "POST", `${reopenedBase}/narrative-identities`, { idempotencyKey: "readonly", type: "CHARACTER", primaryName: "No guardar", aliases: [], workIds: [], provenance: [], evidenceRefs: [] }); expect(rejected.statusCode).toBe(403);
    expect(existsSync(path.join(root, ".studio", "narrative-canon", "review.json"))).toBe(false);
  });

  it("rejects invalid payloads and preserves no writes in a read-only native fixture", async () => {
    const root = await makeFixtureCopy(); roots.push(root); const instance = api(); let session = await open(instance, root, "READ_WRITE"); let base = `/api/v1/projects/${session}`;
    const invalid = await request(instance, "POST", `${base}/narrative-identities`, { idempotencyKey: "invalid", type: "CUSTOM", primaryName: "", aliases: [], workIds: [], provenance: [], evidenceRefs: [] }); expect(invalid.statusCode).toBe(400); expect(existsSync(path.join(root, ".studio", "narrative-identities"))).toBe(false);
    await request(instance, "DELETE", `/api/v1/projects/${session}`); session = await open(instance, root, "READ_ONLY"); base = `/api/v1/projects/${session}`;
    const write = await request(instance, "POST", `${base}/narrative-relationship-types`, { name: "No", category: "SOCIAL", compatibleIdentityTypes: [], directionality: "SYMMETRIC", aliases: [] }); expect(write.statusCode).toBe(403);
    expect(existsSync(path.join(root, ".studio", "narrative-identities"))).toBe(false);
  });

  it("links a projected legacy UUID to a manual identity without duplicating the legacy record", async () => {
    const root = await makeFixtureCopy(); roots.push(root); const sourceRoot = await mkdtemp(path.join(os.tmpdir(), "vertoria-identity-api-source-")); roots.push(sourceRoot);
    const sourcePath = path.join(sourceRoot, "legacy.txt"); await writeFile(sourcePath, "Rowan Ashbourne opened the door. Rowan waited.", "utf8");
    const core = await openLocalProject(root, { mode: "READ_WRITE" }); let legacyId = "";
    try { const source = await core.sources.importLocal(sourcePath); await core.sources.normalize(source.source.sourceId); await core.discovery.run(core.snapshot); const extraction = await core.entities.extract(core.snapshot); const candidate = extraction.candidates.find((item) => item.nameCandidate === "Rowan Ashbourne"); expect(candidate).toBeTruthy(); legacyId = (await core.entities.review(candidate!.candidateId, "ACCEPTED")).confirmedEntities[0]!.entityId; }
    finally { await core.close(); }
    const instance = api(); const session = await open(instance, root, "READ_WRITE"); const base = `/api/v1/projects/${session}`;
    const manualResponse = await request(instance, "POST", `${base}/narrative-identities`, { idempotencyKey: "manual-peer", type: "CHARACTER", primaryName: "Personaje manual", aliases: [], workIds: [], provenance: [], evidenceRefs: [] }); expect(manualResponse.statusCode).toBe(201); const manual = data<{ identityId: string }>(manualResponse);
    const entityReads = vi.spyOn(NarrativeEntityStore.prototype, "get");
    const listResponse = await request(instance, "GET", `${base}/narrative-identities`);
    const listed = data<{ identityId: string; legacyEntityId?: string; revisionTag:string }[]>(listResponse);
    expect(listResponse.statusCode).toBe(200); expect(entityReads).toHaveBeenCalledTimes(1); expect(listed.filter((item) => item.identityId === legacyId)).toHaveLength(1); expect(listed.find((item) => item.identityId === legacyId)?.legacyEntityId).toBe(legacyId);
    const legacy = listed.find((item) => item.identityId === legacyId)!; const legacyUpdate = await request(instance, "PATCH", `${base}/narrative-identities/${legacyId}`, { expectedRevision: legacy.revisionTag, patch: { primaryName: "Rowan Ashbourne revisado", aliases: ["Rowan"] } }); expect(legacyUpdate.statusCode).toBe(200); expect(data<{identityId:string;legacyEntityId:string;primaryName:string}>(legacyUpdate)).toMatchObject({identityId:legacyId,legacyEntityId:legacyId,primaryName:"Rowan Ashbourne revisado"});
    const friendship = data<{ relationshipTypeId: string }[]>(await request(instance, "GET", `${base}/narrative-relationship-types`)).find((item) => (item as unknown as { name: string }).name === "Amistad")!;
    const linked = await request(instance, "POST", `${base}/narrative-relationships`, { relationshipTypeId: friendship.relationshipTypeId, direction: "SYMMETRIC", participants: [{ identityId: legacyId, role: "Amigo" }, { identityId: manual.identityId, role: "Amiga" }], workIds: [], evidenceRefs: [], provenance: [] }); expect(linked.statusCode).toBe(201);
    const registry = JSON.parse(await readFile(path.join(root, ".studio", "narrative-identities", "registry.json"), "utf8")) as { identities: { identityId: string }[] }; expect(registry.identities.map((item) => item.identityId)).toEqual([manual.identityId]);
  });

  it("persists Wiki article sections on the stable identity UUID and protects READ_ONLY and revisions", async () => {
    const root=await makeFixtureCopy();roots.push(root);const instance=api();let session=await open(instance,root,"READ_WRITE");let base=`/api/v1/projects/${session}`;
    const created=await request(instance,"POST",`${base}/narrative-identities`,{idempotencyKey:"wiki-place",type:"LOCATION",primaryName:"Lugar de fixture",aliases:[],workIds:[],provenance:["Creada para prueba"],evidenceRefs:[]});expect(created.statusCode).toBe(201);const identity=data<{identityId:string}>(created);
    const legacyNote=await request(instance,"POST",`${base}/bible/notes`,{scope:"PROJECT",text:"Nota legacy intacta"});expect(legacyNote.statusCode).toBe(201);
    const biography=await request(instance,"POST",`${base}/bible/notes`,{scope:"ENTITY",entityId:identity.identityId,sectionTitle:"BiografÃ­a",sectionOrder:0,text:"Texto editorial manual"});expect(biography.statusCode).toBe(201);const first=data<{noteId:string;entityId:string;text:string;editorialSection:{title:string;order:number;revision:number;provenance:string[]}}>(biography);expect(first).toMatchObject({entityId:identity.identityId,text:"Texto editorial manual",editorialSection:{title:"BiografÃ­a",order:0,revision:1,provenance:["USER_AUTHORED"]}});
    const custom=data<{noteId:string;editorialSection:{revision:number}}>(await request(instance,"POST",`${base}/bible/notes`,{scope:"ENTITY",entityId:identity.identityId,sectionTitle:"Cultura local",text:"Contenido adicional"}));
    const update=await request(instance,"PATCH",`${base}/bible/notes/${first.noteId}`,{expectedRevision:first.editorialSection.revision,title:"Historia",text:"Texto actualizado"});expect(update.statusCode).toBe(200);expect(data<{editorialSection:{title:string;revision:number};text:string}>(update)).toMatchObject({editorialSection:{title:"Historia",revision:2},text:"Texto actualizado"});
    const conflict=await request(instance,"PATCH",`${base}/bible/notes/${first.noteId}`,{expectedRevision:1,text:"Stale"});expect(conflict.statusCode).toBe(409);
    const reorder=await request(instance,"POST",`${base}/bible/notes/reorder`,{entityId:identity.identityId,orderedNoteIds:[custom.noteId,first.noteId],expectedRevisions:{[custom.noteId]:1,[first.noteId]:2}});expect(reorder.statusCode).toBe(200);expect(data<{noteId:string;editorialSection:{order:number;revision:number}}[]>(reorder).map(note=>[note.noteId,note.editorialSection.order])).toEqual([[custom.noteId,0],[first.noteId,1]]);
    const beforeCanon=await request(instance,"GET",`${base}/narrative-facts`);expect(beforeCanon.statusCode).toBe(200);
    await request(instance,"DELETE",`/api/v1/projects/${session}`);session=await open(instance,root,"READ_ONLY");base=`/api/v1/projects/${session}`;
    const reopened=data<{notes:{notes:{noteId:string;scope:string;text:string;entityId?:string;editorialSection?:{title:string;order:number;revision:number}}[]}}>(await request(instance,"GET",`${base}/bible`));expect(reopened.notes.notes.map(note=>note.text)).toContain("Nota legacy intacta");expect(reopened.notes.notes.find(note=>note.noteId===first.noteId)).toMatchObject({entityId:identity.identityId,text:"Texto actualizado",editorialSection:{title:"Historia",order:1,revision:3}});
    expect((await request(instance,"POST",`${base}/bible/notes`,{scope:"ENTITY",entityId:identity.identityId,sectionTitle:"No guardar",text:"No"})).statusCode).toBe(403);
    expect((await request(instance,"POST",`${base}/bible/notes/reorder`,{entityId:identity.identityId,orderedNoteIds:[first.noteId,custom.noteId],expectedRevisions:{[first.noteId]:3,[custom.noteId]:2}})).statusCode).toBe(403);
    const afterCanon=await request(instance,"GET",`${base}/narrative-facts`);expect(afterCanon.body.data).toEqual(beforeCanon.body.data);
  });
  it("persists manual timeline entries with existing UUID identities and rejects READ_ONLY writes without touching Canon", async () => {
    const root=await makeFixtureCopy();roots.push(root);const instance=api();let session=await open(instance,root,"READ_WRITE");let base=`/api/v1/projects/${session}`;
    const identityResponse=await request(instance,"POST",`${base}/narrative-identities`,{idempotencyKey:"timeline-identity",type:"CHARACTER",primaryName:"Persona de fixture",aliases:[],workIds:[],provenance:[],evidenceRefs:[]});expect(identityResponse.statusCode).toBe(201);const identity=data<{identityId:string}>(identityResponse);
    const canonBefore=await request(instance,"GET",`${base}/narrative-facts`);
    const created=await request(instance,"POST",`${base}/narrative-timeline`,{title:"Acontecimiento sin novela",chronologicalOrder:2,temporalKind:"RELATIVE",temporalLabel:"Tres inviernos antes",eventIdentityId:identity.identityId,participantIdentityIds:[identity.identityId],placeIdentityIds:[],appearances:[{appearanceId:"123e4567-e89b-42d3-a456-426614174000",order:5}],provenance:["USER_AUTHORED"],editorialStatus:"DRAFT"});expect(created.statusCode,JSON.stringify(created.body)).toBe(201);const event=data<{eventId:string;revision:number;chronologicalOrder:number;appearances:{order:number}[]}>(created);expect(event).toMatchObject({chronologicalOrder:2,appearances:[{order:5}]});
    expect((await request(instance,"POST",`${base}/narrative-timeline`,{title:"Referencia inv?lida",chronologicalOrder:3,temporalKind:"UNKNOWN",eventIdentityId:"123e4567-e89b-42d3-a456-426614174099",participantIdentityIds:[],placeIdentityIds:[],appearances:[],provenance:[],editorialStatus:"DRAFT"})).statusCode).toBe(404);
    const updated=await request(instance,"PATCH",`${base}/narrative-timeline/${event.eventId}`,{expectedRevision:event.revision,patch:{chronologicalOrder:8}});expect(updated.statusCode).toBe(200);expect(data<{appearances:{order:number}[]}>(updated).appearances).toEqual([{appearanceId:"123e4567-e89b-42d3-a456-426614174000",order:5}]);
    const afterCanon=await request(instance,"GET",`${base}/narrative-facts`);expect(afterCanon.body.data).toEqual(canonBefore.body.data);
    await instance.close();session=await open(instance,root,"READ_ONLY");base=`/api/v1/projects/${session}`;expect(data<{eventId:string}[]>(await request(instance,"GET",`${base}/narrative-timeline`))).toHaveLength(1);expect((await request(instance,"PATCH",`${base}/narrative-timeline/${event.eventId}`,{expectedRevision:2,patch:{title:"No escribir"}})).statusCode).toBe(403);
  });

});

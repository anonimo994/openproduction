import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { VertoriaApplicationApi, type ApiResponse } from "../apps/server/src/application-api.js";
import { FileRecentProjectsStore } from "../apps/server/src/recent-projects-store.js";
import { makeFixtureCopy, removeFixtureCopy } from "./helpers.js";
import { createDefaultAdaptationStrategyInput } from "../packages/core/src/application/adaptation-strategy-defaults.js";
import { openLocalProject } from "../packages/core/src/infrastructure/open-local-project.js";

const token="m4a-api-test-token";const roots:string[]=[];const apis:VertoriaApplicationApi[]=[];
afterEach(async()=>{await Promise.all(apis.splice(0).map(api=>api.close()));await Promise.all(roots.splice(0).map(removeFixtureCopy));});
function request(api:VertoriaApplicationApi,method:string,url:string,body?:unknown,authenticated=true){return api.handle({method,url,headers:{host:"localhost",...(authenticated?{"x-vertoria-token":token}:{})},...(body===undefined?{}:{body})});}
function data<T>(response:ApiResponse):T{return(response.body as {data:T}).data;}

describe("M4A adaptation strategy API",()=>{
  it("requires the local token, exposes read-only inspection, and rejects writes in READ_ONLY",async()=>{
    const root=await makeFixtureCopy(process.cwd());roots.push(root);const appData=mkdtempSync(path.join(os.tmpdir(),"vertoria-m4a-api-"));roots.push(appData);
    const api=new VertoriaApplicationApi({token,recentProjectsStore:new FileRecentProjectsStore(appData)});apis.push(api);
    const opened=await request(api,"POST","/api/v1/projects/open",{projectRoot:root,mode:"READ_ONLY"});expect(opened.statusCode).toBe(201);const session=data<{session_id:string}>(opened).session_id;
    expect((await request(api,"GET",`/api/v1/projects/${session}/adaptation/strategy?workId=WORK_missing`,undefined,false)).statusCode).toBe(401);
    const result=await request(api,"GET",`/api/v1/projects/${session}/adaptation/strategy?workId=WORK_missing`);expect(data<{status:string}>(result).status).toBe("NOT_AVAILABLE");
    const create=await request(api,"POST",`/api/v1/projects/${session}/adaptation/strategy`,{workId:"WORK_missing"});expect(create.statusCode).toBe(403);expect((create.body as {error:{code:string}}).error.code).toBe("READ_ONLY");
    const source=await request(api,"PUT",`/api/v1/projects/${session}/adaptation/strategy/WORK_missing/editorial-source`,{editorialWorkId:"11111111-1111-4111-8111-111111111111"});expect(source.statusCode).toBe(403);expect((source.body as {error:{code:string}}).error.code).toBe("READ_ONLY");
  });

  it("accepts and persists targetLanguage through the strategy PATCH",async()=>{
    const root=await makeFixtureCopy(process.cwd());roots.push(root);const appData=mkdtempSync(path.join(os.tmpdir(),"vertoria-m4a-language-api-"));roots.push(appData);const sourceRoot=mkdtempSync(path.join(os.tmpdir(),"vertoria-m4a-language-source-"));roots.push(sourceRoot);const sourcePath=path.join(sourceRoot,"story.txt");writeFileSync(sourcePath,"Mateo abrió la puerta.\n\nMateo tenía 42 años.\n\nValdora esperaba.","utf8");
    const local=await openLocalProject(root,{mode:"READ_WRITE"});let workId="";
    try{const imported=await local.sources.importLocal(sourcePath);await local.sources.normalize(imported.source.sourceId);const discovery=await local.discovery.run(local.snapshot);for(const candidate of discovery.workCandidates)await local.discovery.review(candidate.candidateId,"ACCEPTED");const entities=await local.entities.extract(local.snapshot);for(const candidate of entities.candidates.filter(item=>["Mateo","Valdora"].includes(item.nameCandidate)))await local.entities.review(candidate.candidateId,"ACCEPTED");const facts=await local.narrativeCanon.extract(local.snapshot);const age=facts.factCandidates.find(item=>item.predicate==="AGE");if(age)await local.narrativeCanon.review(age.factCandidateId,"ACCEPT");await local.projectBible.build(local.snapshot,"READ_WRITE");const bible=await local.projectBible.get(local.snapshot);workId=bible.bible!.works[0]!.workId;await local.adaptationStrategy.create(local.snapshot,workId,"READ_WRITE");}finally{await local.close();}
    const api=new VertoriaApplicationApi({token,recentProjectsStore:new FileRecentProjectsStore(appData)});apis.push(api);const opened=await request(api,"POST","/api/v1/projects/open",{projectRoot:root,mode:"READ_WRITE"});expect(opened.statusCode).toBe(201);const session=data<{session_id:string}>(opened).session_id;const endpoint=`/api/v1/projects/${session}/adaptation/strategy/${encodeURIComponent(workId)}`;const invalid=await request(api,"PATCH",endpoint,{...createDefaultAdaptationStrategyInput(),targetLanguage:"Español"});expect(invalid.statusCode).toBe(400);expect((invalid.body as {error:{details:{issues:{path:string}[]}}}).error.details.issues.some(issue=>issue.path==="targetLanguage")).toBe(true);const input={...createDefaultAdaptationStrategyInput(),targetLanguage:"es-MX"};const patched=await request(api,"PATCH",endpoint,input);expect(patched.statusCode).toBe(200);expect(data<{strategy:{targetLanguage?:string}}>(patched).strategy.targetLanguage).toBe("es-MX");const reloaded=await request(api,"GET",`/api/v1/projects/${session}/adaptation/strategy?workId=${encodeURIComponent(workId)}`);expect(data<{strategy:{targetLanguage?:string}}>(reloaded).strategy.targetLanguage).toBe("es-MX");
  },30_000);

  it("persists a pilot adaptation episode and its narrative scene origins",async()=>{
    const root=await makeFixtureCopy(process.cwd());roots.push(root);const appData=mkdtempSync(path.join(os.tmpdir(),"vertoria-adaptation-breakdown-"));roots.push(appData);const sourceRoot=mkdtempSync(path.join(os.tmpdir(),"vertoria-adaptation-breakdown-source-"));roots.push(sourceRoot);const sourcePath=path.join(sourceRoot,"pilot.txt");writeFileSync(sourcePath,"Lina llega al puerto. La tormenta cierra la salida. Lina decide ayudar a quienes quedaron atrapados.","utf8");
    const local=await openLocalProject(root,{mode:"READ_WRITE"});let workId="";try{const imported=await local.sources.importLocal(sourcePath);await local.sources.normalize(imported.source.sourceId);const discovery=await local.discovery.run(local.snapshot);for(const candidate of discovery.workCandidates)await local.discovery.review(candidate.candidateId,"ACCEPTED");const entities=await local.entities.extract(local.snapshot);for(const candidate of entities.candidates.filter(item=>item.nameCandidate==="Lina"))await local.entities.review(candidate.candidateId,"ACCEPTED");await local.projectBible.build(local.snapshot,"READ_WRITE");const bible=await local.projectBible.get(local.snapshot);workId=bible.bible!.works[0]!.workId;await local.adaptationStrategy.create(local.snapshot,workId,"READ_WRITE");}finally{await local.close();}
    const api=new VertoriaApplicationApi({token,recentProjectsStore:new FileRecentProjectsStore(appData)});apis.push(api);let opened=await request(api,"POST","/api/v1/projects/open",{projectRoot:root,mode:"READ_WRITE"});const session=data<{session_id:string}>(opened).session_id;const collectionUrl=`/api/v1/projects/${session}/writing/collection`;const editorialWorkId="11111111-1111-4111-8111-111111111111";const nodeId="22222222-2222-4222-8222-222222222222";const collection=await request(api,"PUT",collectionUrl,{expectedRevision:0,collection:{works:[{id:editorialWorkId,title:"Obra sintética",order:0}],nodes:[{id:nodeId,workId:editorialWorkId,parentId:null,kind:"GROUP",title:"Capítulo de prueba",order:0,unitType:"CHAPTER"}]}});expect(collection.statusCode).toBe(200);
    const strategyUrl=`/api/v1/projects/${session}/adaptation/strategy?workId=${encodeURIComponent(workId)}`;const linked=await request(api,"PUT",`/api/v1/projects/${session}/adaptation/strategy/${encodeURIComponent(workId)}/editorial-source`,{editorialWorkId});expect(linked.statusCode).toBe(200);expect(data<{strategy:{editorialWorkId?:string}}>(linked).strategy.editorialWorkId).toBe(editorialWorkId);const retrieved=await request(api,"GET",strategyUrl);expect(data<{strategy:{editorialWorkId?:string}}>(retrieved).strategy.editorialWorkId).toBe(editorialWorkId);const approved=await request(api,"POST",`/api/v1/projects/${session}/adaptation/strategy/${encodeURIComponent(workId)}/approve`,{});expect(approved.statusCode).toBe(200);const strategy=data<{strategy:{strategyId:string;projectId:string}}>(approved).strategy;
    const created=await request(api,"POST",`/api/v1/projects/${session}/episodes`,{code:"ADAPT_01",title:"Piloto",description:"La llegada y la decisión",adaptationBreakdown:{link:{projectId:strategy.projectId,workId,strategyId:strategy.strategyId,editorialWorkId},episodeNumber:1,sourceNodeIds:[nodeId]}});expect(created.statusCode).toBe(201);const episode=data<{id:string;version:number}>(created);
    const scene=await request(api,"POST",`/api/v1/projects/${session}/episodes/${episode.id}/scenes`,{code:"SC01",title:"La tormenta",description:"Lina descubre que el muelle está bloqueado.",dramaticPurpose:"Forzar una decisión",narrativeOriginNodeId:nodeId,order:0});expect(scene.statusCode).toBe(201);const createdScene=data<{id:string;version:number}>(scene);const sceneId=createdScene.id;
    const screenplay={heading:"INT. MUELLE — NOCHE",estimatedDurationSeconds:45,blocks:[{type:"ACTION",text:"La lluvia golpea el muelle vacío."},{type:"CHARACTER",text:"LINA"},{type:"DIALOGUE",text:"No pienso dejarles aquí."},{type:"PARENTHETICAL",text:"(a gritos)"}]};const savedScene=await request(api,"PATCH",`/api/v1/projects/${session}/scenes/${sceneId}`,{expectedVersion:createdScene.version,patch:{screenplay}});expect(savedScene.statusCode).toBe(200);expect(data<{screenplay:typeof screenplay}>(savedScene).screenplay).toEqual(screenplay);
    await api.close();apis.splice(apis.indexOf(api),1);const reopenedApi=new VertoriaApplicationApi({token,recentProjectsStore:new FileRecentProjectsStore(appData)});apis.push(reopenedApi);opened=await request(reopenedApi,"POST","/api/v1/projects/open",{projectRoot:root,mode:"READ_ONLY"});const reopenedSession=data<{session_id:string}>(opened).session_id;const episodes=data<{id:string;adaptationBreakdown:{link:{strategyId:string};sourceNodeIds:string[]}}[]>(await request(reopenedApi,"GET",`/api/v1/projects/${reopenedSession}/episodes`));expect(episodes.find(item=>item.id===episode.id)?.adaptationBreakdown).toMatchObject({link:{strategyId:strategy.strategyId},sourceNodeIds:[nodeId]});const scenes=data<{id:string;narrativeOriginNodeId:string;dramaticPurpose:string;screenplay:typeof screenplay}[]>(await request(reopenedApi,"GET",`/api/v1/projects/${reopenedSession}/episodes/${episode.id}/scenes`));expect(scenes.find(item=>item.id===sceneId)).toMatchObject({narrativeOriginNodeId:nodeId,dramaticPurpose:"Forzar una decisión",screenplay});const forbidden=await request(reopenedApi,"PATCH",`/api/v1/projects/${reopenedSession}/scenes/${sceneId}`,{expectedVersion:data<{version:number}>(await request(reopenedApi,"GET",`/api/v1/projects/${reopenedSession}/scenes/${sceneId}`)).version,patch:{screenplay}});expect(forbidden.statusCode).toBe(403);
  },30_000);

  it("links confirmed source chapters into Writing by reference and exposes only explicit selections to Adaptation",async()=>{
    const root=await makeFixtureCopy(process.cwd());roots.push(root);const appData=mkdtempSync(path.join(os.tmpdir(),"vertoria-source-chapter-link-"));roots.push(appData);const sourceDirectory=path.join(root,"synthetic-chapters");mkdirSync(sourceDirectory,{recursive:true});
    const chapterPaths=[path.join(sourceDirectory,"CH001.txt"),path.join(sourceDirectory,"CH011.txt")];writeFileSync(chapterPaths[0]!,"Primer capítulo sintético.\n","utf8");writeFileSync(chapterPaths[1]! ,"Borrador sintético.\n","utf8");
    const local=await openLocalProject(root,{mode:"READ_WRITE"});let sourceWorkId="";let workId="";let sourceIds:string[]=[];
    try{const imported=[];for(const sourcePath of chapterPaths){const item=await local.sources.importLocal(sourcePath);imported.push(item.source);await local.sources.normalize(item.source.sourceId);}sourceIds=imported.map(item=>item.sourceId);await local.discovery.run(local.snapshot);const discovery=await local.discovery.confirmWork({title:"Obra sintética",sourceIds,divisionCandidateIds:[]});sourceWorkId=discovery.reviewedWorks![0]!.workId;await local.projectBible.build(local.snapshot,"READ_WRITE");const bible=await local.projectBible.get(local.snapshot);workId=bible.bible!.works[0]!.workId;await local.adaptationStrategy.create(local.snapshot,workId,"READ_WRITE");}finally{await local.close();}
    const sourceManifestPath=path.join(root,"00_SOURCES","source-manifest.json");const manifest=JSON.parse(readFileSync(sourceManifestPath,"utf8")) as {sources:Record<string,unknown>[]};manifest.sources=manifest.sources.map((source,index)=>({...source,provenance:{kind:"LEGACY_CANON_CHAPTER",legacyChapterId:index===0?"CH001":"CH011",legacyStatus:index===0?"APPROVED":"WORKING_DRAFT",legacyCanonStatus:index===0?"ACTIVE":"REVIEW_REQUIRED",activeCanon:index===0,recordKind:"chapter",ordinal:index+1,canonManifestRelativePath:"synthetic/canon-manifest.json"}}));writeFileSync(sourceManifestPath,`${JSON.stringify(manifest,null,2)}\n`,"utf8");
    const api=new VertoriaApplicationApi({token,recentProjectsStore:new FileRecentProjectsStore(appData)});apis.push(api);const opened=await request(api,"POST","/api/v1/projects/open",{projectRoot:root,mode:"READ_WRITE"});const session=data<{session_id:string}>(opened).session_id;const prefix=`/api/v1/projects/${session}`;
    const linkUrl=`${prefix}/writing/collection/link-source-work`;const first=await request(api,"POST",linkUrl,{sourceWorkId});expect(first.statusCode).toBe(200);const linked=data<{revision:number;works:{id:string;sourceWorkId?:string}[];nodes:{id:string;title:string;sourceDocumentId?:string;order:number;workId:string}[]}>(first);const linkedWork=linked.works.find(item=>item.sourceWorkId===sourceWorkId)!;const ordered=linked.nodes.filter(node=>node.workId===linkedWork.id).sort((a,b)=>a.order-b.order);expect(ordered.map(node=>node.sourceDocumentId)).toEqual(sourceIds);expect(ordered.map(node=>node.title)).toEqual(["CH001","CH011"]);
    const repeated=data<{revision:number;nodes:unknown[]}>(await request(api,"POST",linkUrl,{sourceWorkId}));expect(repeated.revision).toBe(linked.revision);expect(repeated.nodes).toHaveLength(2);const listedSources=data<{sourceId:string;provenance:{legacyChapterId:string;activeCanon:boolean;legacyStatus:string}}[]>(await request(api,"GET",`${prefix}/sources`));expect(listedSources).toHaveLength(2);expect(listedSources.find(source=>source.provenance.legacyChapterId==="CH011")?.provenance).toMatchObject({activeCanon:false,legacyStatus:"WORKING_DRAFT"});
    const editorialWorkId=linkedWork.id;expect((await request(api,"PUT",`${prefix}/adaptation/strategy/${encodeURIComponent(workId)}/editorial-source`,{editorialWorkId})).statusCode).toBe(200);const approved=data<{strategy:{strategyId:string;projectId:string}}>(await request(api,"POST",`${prefix}/adaptation/strategy/${encodeURIComponent(workId)}/approve`,{})).strategy;const activeNode=ordered[0]!;const draftNode=ordered[1]!;expect(draftNode.sourceDocumentId).toBe(sourceIds[1]);
    const episodeResponse=await request(api,"POST",`${prefix}/episodes`,{code:"ADAPT_01",title:"Selección explícita",description:"Prueba sintética",adaptationBreakdown:{link:{projectId:approved.projectId,workId,strategyId:approved.strategyId,editorialWorkId},episodeNumber:1,sourceNodeIds:[activeNode.id]}});expect(episodeResponse.statusCode).toBe(201);expect(data<{adaptationBreakdown:{sourceNodeIds:string[]}}>(episodeResponse).adaptationBreakdown.sourceNodeIds).toEqual([activeNode.id]);expect(data<{adaptationBreakdown:{sourceNodeIds:string[]}}>(episodeResponse).adaptationBreakdown.sourceNodeIds).not.toContain(draftNode.id);
  },30_000);

  it("links a confirmed source Work into an explicitly selected existing editorial Work without duplication", async () => {
    const root = await makeFixtureCopy(process.cwd()); roots.push(root);
    const appData = mkdtempSync(path.join(os.tmpdir(), "vertoria-link-existing-editorial-work-")); roots.push(appData);
    const sourceDirectory = path.join(root, "synthetic-existing-chapters"); mkdirSync(sourceDirectory, { recursive: true });
    const chapterPaths = [path.join(sourceDirectory, "chapter-a.txt"), path.join(sourceDirectory, "chapter-b.txt")];
    writeFileSync(chapterPaths[0]!, "Capítulo sintético A.\n", "utf8"); writeFileSync(chapterPaths[1]!, "Capítulo sintético B.\n", "utf8");
    const local = await openLocalProject(root, { mode: "READ_WRITE" }); let sourceWorkId = ""; let sourceIds: string[] = [];
    try {
      const imported = [];
      for (const sourcePath of chapterPaths) { const result = await local.sources.importLocal(sourcePath); imported.push(result.source); await local.sources.normalize(result.source.sourceId); }
      sourceIds = imported.map((source) => source.sourceId);
      await local.discovery.run(local.snapshot);
      const discovery = await local.discovery.confirmWork({ title: "Obra de origen sintética", sourceIds, divisionCandidateIds: [] });
      sourceWorkId = discovery.reviewedWorks![0]!.workId;
    } finally { await local.close(); }

    const api = new VertoriaApplicationApi({ token, recentProjectsStore: new FileRecentProjectsStore(appData) }); apis.push(api);
    const opened = await request(api, "POST", "/api/v1/projects/open", { projectRoot: root, mode: "READ_WRITE" });
    const session = data<{ session_id: string }>(opened).session_id; const prefix = `/api/v1/projects/${session}`;
    const targetWorkId = "33333333-3333-4333-8333-333333333333";
    const preservedGroupId = "44444444-4444-4444-8444-444444444444";
    const createdTarget = await request(api, "PUT", `${prefix}/writing/collection`, { expectedRevision: 0, collection: {
      works: [{ id: targetWorkId, title: "Obra editorial manual", order: 0, notes: "Notas que deben conservarse." }],
      nodes: [{ id: preservedGroupId, workId: targetWorkId, parentId: null, kind: "GROUP", title: "Grupo existente", order: 0, unitType: "FOLDER" }],
      documentStatuses: {},
    } });
    expect(createdTarget.statusCode).toBe(200);

    const linkUrl = `${prefix}/writing/collection/link-source-work`;
    const first = await request(api, "POST", linkUrl, { sourceWorkId, targetEditorialWorkId: targetWorkId });
    expect(first.statusCode).toBe(200);
    const result = data<{ revision: number; works: { id: string; title: string; sourceWorkId?: string; notes?: string }[]; nodes: { id: string; title: string; sourceDocumentId?: string; order: number; workId: string }[]; sourceLinkSummary: { targetEditorialWorkId: string; linkedChapterCount: number; alreadyLinkedChapterCount: number } }>(first);
    expect(result.sourceLinkSummary).toEqual({ targetEditorialWorkId: targetWorkId, linkedChapterCount: 2, alreadyLinkedChapterCount: 0 });
    expect(result.works).toHaveLength(1);
    expect(result.works[0]).toMatchObject({ id: targetWorkId, title: "Obra editorial manual", sourceWorkId, notes: "Notas que deben conservarse." });
    expect(result.nodes.find((node) => node.id === preservedGroupId)).toMatchObject({ title: "Grupo existente", workId: targetWorkId });
    const linkedNodes = result.nodes.filter((node) => node.sourceDocumentId).sort((a, b) => a.order - b.order);
    expect(linkedNodes.map((node) => node.sourceDocumentId)).toEqual(sourceIds);
    expect(linkedNodes.every((node) => node.workId === targetWorkId)).toBe(true);

    const repeated = data<typeof result>(await request(api, "POST", linkUrl, { sourceWorkId, targetEditorialWorkId: targetWorkId }));
    expect(repeated.revision).toBe(result.revision);
    expect(repeated.works[0]?.id).toBe(targetWorkId);
    expect(repeated.nodes.map((node) => node.id).sort()).toEqual(result.nodes.map((node) => node.id).sort());
    expect(repeated.sourceLinkSummary).toEqual({ targetEditorialWorkId: targetWorkId, linkedChapterCount: 0, alreadyLinkedChapterCount: 2 });
  }, 30_000);

  it("links only eligible chapters to an explicit existing Work and reports an unchanged publication copy", async () => {
    const root = await makeFixtureCopy(process.cwd()); roots.push(root);
    const appData = mkdtempSync(path.join(os.tmpdir(), "vertoria-partial-source-link-")); roots.push(appData);
    const sourceDirectory = path.join(root, "synthetic-partial-chapters"); mkdirSync(sourceDirectory, { recursive: true });
    const paths = [path.join(sourceDirectory, "chapter-active.txt"), path.join(sourceDirectory, "chapter-draft-copy.txt")];
    writeFileSync(paths[0]!, "Active synthetic chapter.\n", "utf8"); writeFileSync(paths[1]!, "Draft publication copy.\n", "utf8");
    const local = await openLocalProject(root, { mode: "READ_WRITE" }); let sourceWorkId = ""; let sourceIds: string[] = [];
    try {
      const imported = [];
      for (const sourcePath of paths) { const item = await local.sources.importLocal(sourcePath); imported.push(item.source); await local.sources.normalize(item.source.sourceId); }
      sourceIds = imported.map(item => item.sourceId);
      await local.discovery.run(local.snapshot);
      sourceWorkId = (await local.discovery.confirmWork({ title: "Synthetic source Work", sourceIds, divisionCandidateIds: [] })).reviewedWorks![0]!.workId;
    } finally { await local.close(); }
    const manifestPath = path.join(root, "00_SOURCES", "source-manifest.json");
    const manifest = JSON.parse(readFileSync(manifestPath, "utf8")) as { sources: Record<string, unknown>[] };
    manifest.sources = manifest.sources.map((source, index) => ({ ...source, provenance: { kind: "LEGACY_CANON_CHAPTER", legacyChapterId: index === 0 ? "CH001" : "CH011", legacyStatus: index === 0 ? "APPROVED" : "WORKING_DRAFT", legacyCanonStatus: index === 0 ? "ACTIVE" : "REVIEW_REQUIRED", activeCanon: index === 0, recordKind: index === 0 ? "chapter" : "publication_copy", ordinal: index + 1, canonManifestRelativePath: "synthetic/canon-manifest.json" } }));
    writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, "utf8");

    const api = new VertoriaApplicationApi({ token, recentProjectsStore: new FileRecentProjectsStore(appData) }); apis.push(api);
    const opened = await request(api, "POST", "/api/v1/projects/open", { projectRoot: root, mode: "READ_WRITE" });
    const session = data<{ session_id: string }>(opened).session_id; const prefix = `/api/v1/projects/${session}`;
    const targetWorkId = "55555555-5555-4555-8555-555555555555";
    expect((await request(api, "PUT", `${prefix}/writing/collection`, { expectedRevision: 0, collection: { works: [{ id: targetWorkId, title: "Manual editorial work", order: 0 }], nodes: [], documentStatuses: {} } })).statusCode).toBe(200);
    const linkUrl = `${prefix}/writing/collection/link-source-work`;
    const first = data<{ revision: number; works: { id: string; sourceWorkId?: string }[]; nodes: { id: string; workId: string; sourceDocumentId?: string }[]; sourceLinkSummary: { targetEditorialWorkId: string; linkedChapterCount: number; alreadyLinkedChapterCount: number; excludedChapterCount: number; excludedChapters: { sourceId: string; label: string; reason: string }[] } }>(await request(api, "POST", linkUrl, { sourceWorkId, targetEditorialWorkId: targetWorkId }));
    expect(first.sourceLinkSummary).toEqual({ targetEditorialWorkId: targetWorkId, linkedChapterCount: 1, alreadyLinkedChapterCount: 0, excludedChapterCount: 1, excludedChapters: [{ sourceId: sourceIds[1], label: "CH011", reason: "registro publication_copy; no es unidad de capitulo" }] });
    expect(first.works).toHaveLength(1); expect(first.works[0]?.id).toBe(targetWorkId);
    const linked = first.nodes.filter(node => node.workId === targetWorkId && node.sourceDocumentId); expect(linked.map(node => node.sourceDocumentId)).toEqual([sourceIds[0]]);
    const collection = data<{ works: { id: string }[]; nodes: { sourceDocumentId?: string }[] }>(await request(api, "GET", `${prefix}/writing/collection`));
    expect(collection.works.map(work => work.id)).toEqual([targetWorkId]); expect(collection.nodes.map(node => node.sourceDocumentId).filter(Boolean)).toEqual([sourceIds[0]]);
    const repeated = data<typeof first>(await request(api, "POST", linkUrl, { sourceWorkId, targetEditorialWorkId: targetWorkId }));
    expect(repeated.revision).toBe(first.revision); expect(repeated.nodes.map(node => node.id).sort()).toEqual(first.nodes.map(node => node.id).sort());
    expect(repeated.sourceLinkSummary).toMatchObject({ targetEditorialWorkId: targetWorkId, linkedChapterCount: 0, alreadyLinkedChapterCount: 1, excludedChapterCount: 1 });
    const sources = data<{ sourceId: string; provenance: { legacyChapterId: string; activeCanon: boolean; legacyStatus: string; legacyCanonStatus: string; recordKind: string } }[]>(await request(api, "GET", `${prefix}/sources`));
    expect(sources.find(source => source.sourceId === sourceIds[1])?.provenance).toMatchObject({ legacyChapterId: "CH011", activeCanon: false, legacyStatus: "WORKING_DRAFT", legacyCanonStatus: "REVIEW_REQUIRED", recordKind: "publication_copy" });
  }, 30_000);
});

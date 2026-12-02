import { mkdtemp, readFile, writeFile, mkdir } from "node:fs/promises";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { NormalizeSource } from "../packages/core/src/application/normalize-source.js";
import { DeterministicProjectDiscoveryAnalyzer } from "../packages/core/src/application/deterministic-project-discovery-analyzer.js";
import { LocalSourceLibrary } from "../packages/core/src/infrastructure/sources/local-source-library.js";
import { ProjectDiscoveryStore } from "../packages/core/src/infrastructure/project-discovery-store.js";
import { ProjectDiscoverySchema } from "../packages/core/src/domain/project-discovery.js";
import { openLocalProject } from "../packages/core/src/infrastructure/open-local-project.js";
import { makeFixtureCopy, removeFixtureCopy } from "./helpers.js";
import { VertoriaApplicationApi } from "../apps/server/src/application-api.js";

const roots:string[]=[]; afterEach(async()=>{await Promise.all(roots.splice(0).map(removeFixtureCopy));});
const sourceId="SRC_12345678123442348234123456789abc";
function analyze(format:"MARKDOWN"|"TXT"|"DOCX",input:string,displayName="synthetic"){const normalized=new NormalizeSource().execute({sourceId,format,text:input});return new DeterministicProjectDiscoveryAnalyzer().execute("project-test",[{sourceId,displayName,format,status:"READY",text:normalized.text,normalizedTextSha256:normalized.normalizedTextSha256,normalizationVersion:"1",blocks:normalized.structure.blocks}],"2026-10-08T00:00:00.000Z");}

describe("M3A deterministic structural discovery",()=>{
  it("discovers explicit Markdown title, prologue, chapters, epilogue and part hierarchy with exact evidence",()=>{
    const result=analyze("MARKDOWN","# Obra de prueba\n\n## Parte I\n\n### Prólogo\n\n### Capítulo 1\n\nTexto narrativo.\n\n### Capítulo II\n\n### Epílogo");
    expect(result.titleCandidates[0]).toMatchObject({title:"Obra de prueba",confidence:0.98,reviewStatus:"UNREVIEWED"});
    expect(result.structureCandidates.map((candidate)=>candidate.type)).toEqual(["PART","PROLOGUE","CHAPTER","CHAPTER","EPILOGUE"]);
    expect(result.structureCandidates[2]?.ordinalCandidate).toBe(1);expect(result.structureCandidates[3]?.ordinalCandidate).toBe(2);
    for(const candidate of [...result.titleCandidates,...result.structureCandidates])expect(candidate.evidence.blockId).toMatch(/^NB_/);
    expect(result.structureCandidates[0]?.level).toBe(2);expect(result.structureCandidates[2]?.endBlockId).toBe(result.structureCandidates[3]?.startBlockId);
    expect(result.structureCandidates[2]?.parentCandidateId).toBe(result.structureCandidates[0]?.candidateId);
    expect(JSON.stringify(result)).not.toMatch(/Character|CanonFact|C:\\\\|\/Users\//);
  });
  it("recognizes Spanish and English text patterns, but not arbitrary uppercase prose",()=>{
    const chapters=analyze("TXT","TÍTULO\n\nCAPÍTULO UNO\n\ntexto\n\nCHAPTER 2\n\nPARTE I\n\nTHIS IS JUST EMPHASIS");
    expect(chapters.structureCandidates.map((candidate)=>candidate.type)).toEqual(["CHAPTER","CHAPTER","PART"]);
    expect(chapters.structureCandidates.map((candidate)=>candidate.method)).toEqual(["TEXT_PATTERN","TEXT_PATTERN","TEXT_PATTERN"]);
    expect(chapters.titleCandidates[0]?.confidence).toBe(0.45);
  });
  it("keeps IDs and candidate ordering deterministic and distinguishes generated time",()=>{
    const first=analyze("MARKDOWN","# Title\n\n# Chapter 1");const second=analyze("MARKDOWN","# Title\n\n# Chapter 1");
    expect(second).toEqual(first);
    const normalized=new NormalizeSource().execute({sourceId,format:"MARKDOWN",text:"# Title\n\n# Chapter 1"});
    const later=new DeterministicProjectDiscoveryAnalyzer().execute("project-test",[{sourceId,displayName:"synthetic",format:"MARKDOWN",status:"READY",text:normalized.text,normalizationVersion:"1",normalizedTextSha256:normalized.normalizedTextSha256,blocks:normalized.structure.blocks}],"2026-10-09T00:00:00.000Z");
    expect(later.discoveryId).toBe(first.discoveryId);
  });
  it("returns a partial result while reporting an unavailable source",()=>{
    const normalized=new NormalizeSource().execute({sourceId,format:"TXT",text:"Capítulo 1\n\nTexto."});
    const result=new DeterministicProjectDiscoveryAnalyzer().execute("p",[
      {sourceId,displayName:"ready.txt",format:"TXT",status:"READY",text:normalized.text,normalizedTextSha256:normalized.normalizedTextSha256,normalizationVersion:"1",blocks:normalized.structure.blocks},
      {sourceId:"SRC_12345678123442348234123456789abd",displayName:"scan.pdf",format:"PDF",status:"UNAVAILABLE",blocks:[]},
    ],"2026-10-08T00:00:00.000Z");
    expect(result.status).toBe("PARTIAL");expect(result.ambiguities[0]?.code).toBe("UNAVAILABLE_SOURCE");expect(result.structureCandidates).toHaveLength(1);
  });
  it("classifies screenplay-like filenames as adaptation with source-metadata evidence",()=>{
    const result=analyze("DOCX","SAMPLE PRODUCTION\n\nCAPÍTULO 1\n\nTexto narrativo.","Sample Production - Capítulo 1 - Guion cinematográfico.docx");
    expect(result.titleCandidates[0]?.title).toBe("SAMPLE PRODUCTION");
    expect(result.structureCandidates.map((item)=>item.type)).toContain("CHAPTER");
    expect(result.sourceRoleCandidates[0]).toMatchObject({role:"ADAPTATION",confidence:0.78,method:"SOURCE_METADATA"});
    expect(result.sourceRoleCandidates[0]?.evidence).toEqual([{evidenceType:"SOURCE_METADATA",sourceId,field:"displayName",value:"Sample Production - Capítulo 1 - Guion cinematográfico.docx"}]);
  });
  it("keeps a lone unsignaled source UNKNOWN and does not treat script notes as a screenplay",()=>{
    const lone=analyze("TXT","Una narración corriente que no acaba siendo título.","documento.txt");
    const notes=analyze("TXT","Ideas para revisar después.","script_notes.txt");
    expect(lone.sourceRoleCandidates[0]?.role).toBe("UNKNOWN");
    expect(notes.sourceRoleCandidates[0]?.role).toBe("SUPPLEMENTAL");
  });
  it("proposes primary narrative only with positive filename and complete structural signals",()=>{
    const result=analyze("MARKDOWN","# Mi novela\n\n## Prólogo\n\n## Capítulo 1\n\n## Capítulo 2\n\n## Epílogo","novela_completa.md");
    expect(result.sourceRoleCandidates[0]).toMatchObject({role:"PRIMARY_NARRATIVE",confidence:0.92,method:"SOURCE_METADATA_AND_STRUCTURE"});
    expect(Array.isArray(result.sourceRoleCandidates[0]?.evidence)).toBe(true);
  });
  it("evaluates each source independently across a multi-source project",()=>{
    const formats:[string,"MARKDOWN"|"TXT"|"DOCX",string][]=[["SRC_12345678123442348234123456789abc","MARKDOWN","novela.md"],["SRC_12345678123442348234123456789abd","DOCX","guion.docx"],["SRC_12345678123442348234123456789abe","TXT","notas.txt"]];
    const sources=formats.map(([id,format,name])=>{const normalized=new NormalizeSource().execute({sourceId:id,format,text:format==="MARKDOWN"?"# Mi obra\n\n## Prólogo\n\n## Capítulo 1\n\n## Capítulo 2\n\n## Epílogo":"Texto de ejemplo sin estructura fuerte."});return {sourceId:id,displayName:name,format,status:"READY",text:normalized.text,normalizedTextSha256:normalized.normalizedTextSha256,normalizationVersion:"1",blocks:normalized.structure.blocks};});
    const result=new DeterministicProjectDiscoveryAnalyzer().execute("project-test",sources,"2026-10-08T00:00:00.000Z");
    expect(result.sourceRoleCandidates.map((candidate)=>candidate.role)).toEqual(["PRIMARY_NARRATIVE","ADAPTATION","SUPPLEMENTAL"]);
    expect(result.workCandidates.map((candidate)=>candidate.sourceIds)).toEqual(sources.map((source)=>[source.sourceId]));
  });
  it("loads a version-one discovery shape while marking it stale for explicit re-analysis",()=>{
    const result=analyze("MARKDOWN","# Mi novela\n\n## Capítulo 1","novela.md");
    const old={...result,discoveryVersion:"1" as const,sourceRoleCandidates:result.sourceRoleCandidates.map((candidate)=>({...candidate,evidence:{sourceId,blockId:result.structureCandidates[0]!.startBlockId,locator:{sourceId,normalizedStart:0,normalizedEnd:12},snippet:"## Capítulo 1"}}))};
    expect(ProjectDiscoverySchema.safeParse(old).success).toBe(true);
  });
  it("reads a legacy version-one artifact as stale without rewriting it",async()=>{
    const root=await makeFixtureCopy(process.cwd());roots.push(root);const discoveryDir=path.join(root,".studio","discovery");await mkdir(discoveryDir,{recursive:true});
    const legacy={...new DeterministicProjectDiscoveryAnalyzer().execute("legacy-project",[],"2026-10-08T00:00:00.000Z"),discoveryVersion:"1"};
    const artifact=path.join(discoveryDir,"latest.json");const original=JSON.stringify(legacy);await writeFile(artifact,original);
    const session=await openLocalProject(root,{mode:"READ_ONLY"});
    try {const view=await new ProjectDiscoveryStore(root,new LocalSourceLibrary(root)).get(session.snapshot);expect(view.status).toBe("STALE");expect(await readFile(artifact,"utf8")).toBe(original);}finally{await session.close();}
  });
  it("persists review decisions through rediscovery and reports stale normalized inputs",async()=>{
    const root=await makeFixtureCopy(process.cwd());roots.push(root);const external=path.join(root,"external");await mkdir(external);
    const sourcePath=path.join(external,"work.md");await writeFile(sourcePath,"# Ensayo\n\n## Capítulo 1\n\nTexto.");
    const library=new LocalSourceLibrary(root);await library.importLocal(sourcePath);
      const session=await openLocalProject(root,{mode:"READ_WRITE"});
    try {
      const store=new ProjectDiscoveryStore(root,library,()=>"2026-10-08T00:00:00.000Z");
      const created=await store.run(session.snapshot);const title=created.titleCandidates[0]!;
      await store.review(title.candidateId,"ACCEPTED");const rerun=await store.run(session.snapshot);
      expect(rerun.titleCandidates[0]?.reviewStatus).toBe("ACCEPTED");expect((await store.get(session.snapshot)).status).toBe("READY");
      const reopened=new ProjectDiscoveryStore(root,library,()=>"2026-10-08T00:00:00.000Z");expect((await reopened.get(session.snapshot)).discovery?.titleCandidates[0]?.reviewStatus).toBe("ACCEPTED");
      const source=created.sourceSnapshots[0]!;const artifact=path.join(root,".studio/discovery/latest.json");const saved=await readFile(artifact,"utf8");const tampered=JSON.parse(saved) as {titleCandidates:{evidence:{snippet:string}}[]};tampered.titleCandidates[0]!.evidence.snippet="texto manipulado";await writeFile(artifact,JSON.stringify(tampered));await expect(store.get(session.snapshot)).rejects.toMatchObject({code:"INVALID_DISCOVERY"});await writeFile(artifact,saved);
      const manifest=JSON.parse(await readFile(path.join(root,"00_SOURCES/source-manifest.json"),"utf8")) as {sources:{sourceId:string;normalization:{normalizedTextRelativePath:string}}[]};
      await writeFile(path.join(root,...manifest.sources[0]!.normalization.normalizedTextRelativePath.split("/")),"# Cambio\n");
      expect((await store.get(session.snapshot)).status).toBe("STALE");expect(source.sourceId).toBe(manifest.sources[0]?.sourceId);
    } finally { await session.close(); }
  });
  it("confirms an ordered multi-source Work without changing source-local candidates or canon",async()=>{
    const root=await makeFixtureCopy(process.cwd());roots.push(root);const external=path.join(root,"external");await mkdir(external);const first=path.join(external,"first.md"),second=path.join(external,"second.md");await writeFile(first,"# Chapter One\n\nText.");await writeFile(second,"# Chapter Two\n\nMore text.");
    const library=new LocalSourceLibrary(root);const a=await library.importLocal(first);const b=await library.importLocal(second);await library.normalize(a.source.sourceId);await library.normalize(b.source.sourceId);const session=await openLocalProject(root,{mode:"READ_WRITE"});
    try {const canonBefore=structuredClone(session.snapshot.canonChapters);const store=new ProjectDiscoveryStore(root,library,()=>"2026-10-08T00:00:00.000Z");const discovery=await store.run(session.snapshot);const sourceIds=[a.source.sourceId,b.source.sourceId];const divisions=discovery.structureCandidates.filter(item=>sourceIds.includes(item.sourceId)).map(item=>item.candidateId);const result=await store.confirmWork({title:"A user title",sourceIds,divisionCandidateIds:divisions});expect(result.reviewedWorks?.[0]).toMatchObject({title:"A user title",titleOrigin:"USER_PROVIDED",sourceIds,divisionCandidateIds:divisions,actor:"USER",reviewStatus:"USER_CONFIRMED"});expect(result.workCandidates).toHaveLength(2);expect(result.workCandidates.map(item=>item.sourceIds)).toEqual(sourceIds.map(id=>[id]));const rerun=await store.run(session.snapshot);expect(rerun.reviewedWorks).toEqual(result.reviewedWorks);expect((await store.get(session.snapshot)).status).toBe("READY");expect(session.snapshot.canonChapters).toEqual(canonBefore);}
    finally {await session.close();}
  });
  it("requires the local token and rejects discovery writes from READ_ONLY",async()=>{
    const root=await makeFixtureCopy(process.cwd());roots.push(root);
    const api=new VertoriaApplicationApi({token:"discovery-test-token",recentProjectsStore:{record:async()=>undefined,list:async()=>[],remove:async()=>false,last:async()=>null}});
    const opened=await api.handle({method:"POST",url:"/api/v1/projects/open",headers:{host:"localhost","x-vertoria-token":"discovery-test-token"},body:{projectRoot:root,mode:"READ_ONLY"}});
    const session=(opened.body.data as {session_id:string}).session_id;
    const hidden=await api.handle({method:"GET",url:`/api/v1/projects/${session}/discovery`,headers:{host:"localhost"}});
    const write=await api.handle({method:"POST",url:`/api/v1/projects/${session}/discovery`,headers:{host:"localhost","x-vertoria-token":"discovery-test-token"},body:{}});
    expect(hidden.statusCode).toBe(401);expect(write.statusCode).toBe(403);
    await api.close();
  });
});

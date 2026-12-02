import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { LocalSourceLibrary } from "../packages/core/src/infrastructure/sources/local-source-library.js";
import { openLocalProject } from "../packages/core/src/infrastructure/open-local-project.js";
import { makeFixtureCopy, removeFixtureCopy } from "./helpers.js";

const roots:string[]=[];
afterEach(async()=>Promise.all(roots.splice(0).map(removeFixtureCopy)));

describe("M3B narrative entity store",()=>{
  it("reopens the current v7 artifact with candidate, mention, and source provenance intact",async()=>{
    const root=await makeFixtureCopy(process.cwd());roots.push(root);const external=await mkdtemp(path.join(os.tmpdir(),"vertoria-entities-v6-"));roots.push(external);
    const sourcePath=path.join(external,"galiel-source.txt");await writeFile(sourcePath,"Galiel entró en la sala. Galiel habló con Mateo.");
    const first=await openLocalProject(root,{mode:"READ_WRITE",clock:()=>"2026-10-08T00:00:00.000Z"});
    try{const imported=await first.sources.importLocal(sourcePath);await first.sources.normalize(imported.source.sourceId);await first.discovery.run(first.snapshot);const written=await first.entities.extract(first.snapshot);expect(written.entityExtractionVersion).toBe("7");expect(written.confirmedEntities).toHaveLength(0);}
    finally{await first.close();}
    const second=await openLocalProject(root,{mode:"READ_ONLY"});
    try{const reopened=await second.entities.get(second.snapshot);expect(reopened.status).toBe("READY");expect(reopened.extraction?.entityExtractionVersion).toBe("7");expect(reopened.extraction?.candidates.length).toBeGreaterThan(0);expect(reopened.extraction?.mentions.length).toBeGreaterThan(0);expect(reopened.extraction?.sourceSnapshots[0]?.sourceId).toBe(reopened.extraction?.mentions[0]?.sourceId);expect(reopened.extraction?.confirmedEntities).toHaveLength(0);}
    finally{await second.close();}
  });

  it("resolves short/full names to one confirmed identity and persists per-mention exclusions and type",async()=>{
    const root=await makeFixtureCopy(process.cwd());roots.push(root);const external=await mkdtemp(path.join(os.tmpdir(),"vertoria-coreference-"));roots.push(external);const sourcePath=path.join(external,"story.txt");await writeFile(sourcePath,"Rowan Ashbourne entró en la sala. Rowan habló. La familia Ashbourne observó.");
    const session=await openLocalProject(root,{mode:"READ_WRITE"});let entityId="";let excludedMentionId="";
    try{const source=await session.sources.importLocal(sourcePath);await session.sources.normalize(source.source.sourceId);await session.discovery.run(session.snapshot);const extraction=await session.entities.extract(session.snapshot);const short=extraction.candidates.find(item=>item.nameCandidate==="Rowan");const full=extraction.candidates.find(item=>item.nameCandidate==="Rowan Ashbourne");expect(short).toBeTruthy();expect(full).toBeTruthy();const accepted=await session.entities.review(short!.candidateId,"ACCEPTED",{type:"CHARACTER",displayName:"Rowan"});entityId=accepted.confirmedEntities[0]!.entityId;const merged=await session.entities.resolveSameEntity(full!.candidateId,entityId,"Rowan");expect(merged.confirmedEntities).toHaveLength(1);expect(merged.confirmedEntities[0]?.surfaceForms).toEqual(expect.arrayContaining(["Rowan","Rowan Ashbourne"]));expect(merged.confirmedEntities[0]?.mentionIds.length).toBe(short!.mentionIds.length+full!.mentionIds.length);excludedMentionId=merged.confirmedEntities[0]!.mentionIds.find(id=>merged.mentions.find(item=>item.mentionId===id)?.surfaceText==="Rowan Ashbourne")!;await session.entities.setMentionDisposition(full!.candidateId,excludedMentionId,"NOT_ENTITY_USE");const excluded=(await session.entities.get(session.snapshot)).extraction!;expect(excluded.confirmedEntities[0]?.mentionIds).not.toContain(excludedMentionId);expect(excluded.mentions.find(item=>item.mentionId===excludedMentionId)?.assignmentStatus).toBe("NOT_ENTITY_USE");const typed=await session.entities.updateConfirmedEntity(entityId,{type:"FAMILY_HOUSE",surfaceForms:["Casa Rowan","Rowan"]});expect(typed.confirmedEntities[0]).toMatchObject({type:"FAMILY_HOUSE",surfaceForms:["Casa Rowan","Rowan"]});const rerun=await session.entities.extract(session.snapshot);expect(rerun.confirmedEntities).toHaveLength(1);expect(rerun.confirmedEntities[0]).toMatchObject({entityId,type:"FAMILY_HOUSE",surfaceForms:["Casa Rowan","Rowan"]});expect(rerun.confirmedEntities[0]?.mentionIds).not.toContain(excludedMentionId);}
    finally{await session.close();}
    const reopened=await openLocalProject(root,{mode:"READ_ONLY"});try{const result=await reopened.entities.get(reopened.snapshot);expect(result.extraction?.confirmedEntities).toHaveLength(1);expect(result.extraction?.confirmedEntities[0]).toMatchObject({entityId,type:"FAMILY_HOUSE",surfaceForms:["Casa Rowan","Rowan"]});expect(result.extraction?.confirmedEntities[0]?.mentionIds).not.toContain(excludedMentionId);expect(result.extraction?.mentions.find(item=>item.mentionId===excludedMentionId)?.assignmentStatus).toBe("NOT_ENTITY_USE");}finally{await reopened.close();}
  });

  it("uses the project snapshot, persists traceable candidates, preserves exact review on rerun, and marks changed normalized content stale",async()=>{
    const root=await makeFixtureCopy(process.cwd());roots.push(root);const external=await mkdtemp(path.join(os.tmpdir(),"vertoria-entities-"));roots.push(external);
    const sourcePath=path.join(external,"synthetic.txt");await writeFile(sourcePath,"El doctor Mateo abrió la puerta.\n\nMateo salió.\n\nValdora esperaba.");
    const session=await openLocalProject(root,{mode:"READ_WRITE",clock:()=>"2026-10-08T00:00:00.000Z"});
    try{
      const imported=await session.sources.importLocal(sourcePath);await session.sources.normalize(imported.source.sourceId);await session.discovery.run(session.snapshot);
      const extracted=await session.entities.extract(session.snapshot);const mateo=extracted.candidates.find(item=>item.nameCandidate==="Mateo")!;
      expect(mateo.typeCandidate).toBe("CHARACTER");expect((await session.entities.get(session.snapshot)).status).toBe("READY");
      await session.entities.review(mateo.candidateId,"ACCEPTED");const proposal=JSON.parse(await readFile(path.join(root,".studio/entities/latest.json"),"utf8")) as {candidates:{candidateId:string;reviewStatus:string}[]};const reviewState=JSON.parse(await readFile(path.join(root,".studio/entity-reviews/latest.json"),"utf8")) as {records:Record<string,{reviewStatus:string}>};expect(proposal.candidates.find(item=>item.candidateId===mateo.candidateId)?.reviewStatus).toBe("UNREVIEWED");expect(Object.values(reviewState.records).some(record=>record.reviewStatus==="ACCEPTED")).toBe(true);await session.entities.correct(mateo.candidateId,{type:"UNKNOWN",displayName:"Mateo Editado"});const rerun=await session.entities.extract(session.snapshot);expect(rerun.candidates.find(item=>item.candidateId===mateo.candidateId)).toMatchObject({reviewStatus:"ACCEPTED",reviewedType:"UNKNOWN",displayNameOverride:"Mateo Editado"});expect(rerun.confirmedEntities[0]).toMatchObject({displayName:"Mateo Editado",type:"UNKNOWN"});
      const manifest=JSON.parse(await readFile(path.join(root,"00_SOURCES/source-manifest.json"),"utf8")) as {sources:{sourceId:string;normalization:{normalizedTextRelativePath:string}}[]};
      const normalizedPath=path.join(root,...manifest.sources[0]!.normalization.normalizedTextRelativePath.split("/"));await writeFile(normalizedPath,"El doctor Mateo abrió la puerta.\n\nCambio.");expect((await session.entities.get(session.snapshot)).status).toBe("STALE");
    }finally{await session.close();}
  });

  it("returns a controlled error for a tampered artifact without overwriting it",async()=>{
    const root=await makeFixtureCopy(process.cwd());roots.push(root);const session=await openLocalProject(root,{mode:"READ_ONLY"});
    try{const target=path.join(root,".studio/entities/latest.json");await import("node:fs/promises").then(fs=>fs.mkdir(path.dirname(target),{recursive:true}));await writeFile(target,"{not-json");await expect(session.entities.get(session.snapshot)).rejects.toMatchObject({code:"INVALID_ENTITY_EXTRACTION"});expect(await readFile(target,"utf8")).toBe("{not-json");}finally{await session.close();}
  });

  it("persists a rejection outside the proposal, survives re-extraction and reopen, and stays out of Bible",async()=>{
    const root=await makeFixtureCopy(process.cwd());roots.push(root);const external=await mkdtemp(path.join(os.tmpdir(),"vertoria-entity-reject-"));roots.push(external);const sourcePath=path.join(external,"story.txt");await writeFile(sourcePath,"Mateo abrió la puerta.");
    const session=await openLocalProject(root,{mode:"READ_WRITE",clock:()=>"2026-10-08T00:00:00.000Z"});let candidateId="";
    try{const source=await session.sources.importLocal(sourcePath);await session.sources.normalize(source.source.sourceId);await session.discovery.run(session.snapshot);const extraction=await session.entities.extract(session.snapshot);const candidate=extraction.candidates.find(item=>item.nameCandidate==="Mateo")!;candidateId=candidate.candidateId;await session.entities.review(candidateId,"REJECTED");expect((await session.entities.get(session.snapshot)).extraction?.candidates.find(item=>item.candidateId===candidateId)?.reviewStatus).toBe("REJECTED");await session.entities.extract(session.snapshot);const bible=await session.projectBible.build(session.snapshot,"READ_WRITE");expect(bible.entityEntries.some(item=>item.displayName==="Mateo")).toBe(false);}
    finally{await session.close();}
    const reopened=await openLocalProject(root,{mode:"READ_ONLY"});try{const state=await reopened.entities.get(reopened.snapshot);expect(state.extraction?.candidates.find(item=>item.candidateId===candidateId)?.reviewStatus).toBe("REJECTED");expect(state.extraction?.confirmedEntities).toHaveLength(0);}finally{await reopened.close();}
  });

  it("migrates existing human decisions once without changing the proposal artifact",async()=>{
    const root=await makeFixtureCopy(process.cwd());roots.push(root);const external=await mkdtemp(path.join(os.tmpdir(),"vertoria-entity-migrate-"));roots.push(external);const sourcePath=path.join(external,"story.txt");await writeFile(sourcePath,"Mateo abrió la puerta.");const session=await openLocalProject(root,{mode:"READ_WRITE"});
    try{const source=await session.sources.importLocal(sourcePath);await session.sources.normalize(source.source.sourceId);await session.discovery.run(session.snapshot);const extraction=await session.entities.extract(session.snapshot);const candidate=extraction.candidates.find(item=>item.nameCandidate==="Mateo")!;candidate.reviewStatus="ACCEPTED";candidate.entityId="00000000-0000-4000-8000-000000000001";extraction.confirmedEntities.push({entityId:candidate.entityId,candidateId:candidate.candidateId,workCandidateId:candidate.workCandidateId,sourceId:candidate.sourceId,displayName:candidate.nameCandidate,type:candidate.typeCandidate,mentionIds:[...candidate.mentionIds],origin:"EXTRACTED",createdAt:extraction.generatedAt});await writeFile(path.join(root,".studio/entities/latest.json"),JSON.stringify(extraction));expect(await session.entities.migrateLegacyReviews()).toEqual({migrated:1});expect(await session.entities.migrateLegacyReviews()).toEqual({migrated:0});const stored=JSON.parse(await readFile(path.join(root,".studio/entities/latest.json"),"utf8"));expect(stored.candidates.find((item:{candidateId:string})=>item.candidateId===candidate.candidateId).reviewStatus).toBe("ACCEPTED");expect((await session.entities.get(session.snapshot)).extraction?.confirmedEntities).toHaveLength(1);}
    finally{await session.close();}
  });
});

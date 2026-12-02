import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createDefaultAdaptationStrategyInput, permissionsForFidelity } from "../packages/core/src/application/adaptation-strategy-defaults.js";
import { AdaptationStrategyInputSchema } from "../packages/core/src/domain/adaptation-strategy.js";
import { openLocalProject } from "../packages/core/src/infrastructure/open-local-project.js";
import { makeFixtureCopy, removeFixtureCopy } from "./helpers.js";

const roots:string[]=[];
afterEach(async()=>Promise.all(roots.splice(0).map(removeFixtureCopy)));

describe("M4A adaptation strategy",()=>{
  it("provides explicit product defaults and validates editorial policy boundaries",()=>{
    const defaults=createDefaultAdaptationStrategyInput();
    expect(defaults.targetFormat).toEqual({type:"VERTICAL_SHORT_DRAMA",aspectRatio:"9:16"});
    expect(defaults.durationPolicy).toEqual({minSeconds:45,targetSeconds:60,maxSeconds:90});
    expect(defaults.episodeCountPolicy).toEqual({type:"AUTO"});
    expect(defaults.sourceScope).toEqual({type:"FULL_WORK"});
    expect(defaults.audienceNotes).toBeUndefined();
    expect(AdaptationStrategyInputSchema.safeParse({...defaults,durationPolicy:{minSeconds:60,targetSeconds:45,maxSeconds:90}}).success).toBe(false);
    expect(AdaptationStrategyInputSchema.safeParse({...defaults,episodeCountPolicy:{type:"RANGE",min:5,max:4}}).success).toBe(false);
    expect(AdaptationStrategyInputSchema.safeParse({...defaults,adaptationPriorities:["PACE","PACE"]}).success).toBe(false);
    expect(AdaptationStrategyInputSchema.safeParse({...defaults,targetLanguage:"es-MX"}).success).toBe(true);
    expect(AdaptationStrategyInputSchema.safeParse({...defaults,targetLanguage:"Español"}).success).toBe(false);
    expect(permissionsForFidelity("STRICT").allowCharacterMerging).toBe(false);
    expect(permissionsForFidelity("FREE").allowCharacterMerging).toBe(true);
  });

  it("persists per-Work drafts, preserves approval history, detects stale Bible, and is read-only safe",async()=>{
    const root=await makeFixtureCopy(process.cwd());roots.push(root);const external=await mkdtemp(path.join(os.tmpdir(),"vertoria-m4a-"));roots.push(external);
    const sourcePath=path.join(external,"story.txt");await writeFile(sourcePath,"Mateo abrió la puerta.\n\nMateo tenía 42 años.\n\nValdora esperaba.");
    const session=await openLocalProject(root,{mode:"READ_WRITE",clock:()=>"2026-10-09T00:00:00.000Z"});
    try{
      const imported=await session.sources.importLocal(sourcePath);await session.sources.normalize(imported.source.sourceId);const discovery=await session.discovery.run(session.snapshot);for(const candidate of discovery.workCandidates)await session.discovery.review(candidate.candidateId,"ACCEPTED");
      const extracted=await session.entities.extract(session.snapshot);for(const candidate of extracted.candidates.filter(c=>["Mateo","Valdora"].includes(c.nameCandidate)))await session.entities.review(candidate.candidateId,"ACCEPTED");
      const facts=await session.narrativeCanon.extract(session.snapshot);const age=facts.factCandidates.find(f=>f.predicate==="AGE");if(age)await session.narrativeCanon.review(age.factCandidateId,"ACCEPT");
      await session.projectBible.build(session.snapshot,"READ_WRITE");const bible=await session.projectBible.get(session.snapshot);const workId=bible.bible!.works[0]!.workId;
      let view=await session.adaptationStrategy.create(session.snapshot,workId,"READ_WRITE");expect(view.status).toBe("READY");expect(view.strategy?.approvalStatus).toBe("DRAFT");expect(view.strategy?.adaptationNotes).toBeUndefined();
      await expect(session.adaptationStrategy.create(session.snapshot,workId,"READ_WRITE")).rejects.toMatchObject({code:"STRATEGY_ALREADY_EXISTS"});
      await expect(session.adaptationStrategy.update(session.snapshot,workId,{...createDefaultAdaptationStrategyInput(),sourceScope:{type:"SELECTED_DIVISIONS",divisionIds:["DC_00000000000000000000000000000000"]}},"READ_WRITE")).rejects.toMatchObject({code:"INVALID_SOURCE_SCOPE"});
      view=await session.adaptationStrategy.approve(session.snapshot,workId,"READ_WRITE");expect(view.effectiveReady).toBe(true);expect(view.strategy?.approvalHistory).toHaveLength(1);
      const edited={...createDefaultAdaptationStrategyInput(),targetLanguage:"es-MX",adaptationNotes:"Decisión editorial humana."};view=await session.adaptationStrategy.update(session.snapshot,workId,edited,"READ_WRITE");expect(view.strategy?.targetLanguage).toBe("es-MX");expect(view.strategy?.approvalStatus).toBe("DRAFT");expect(view.strategy?.approvalHistory).toHaveLength(1);
      view=await session.adaptationStrategy.approve(session.snapshot,workId,"READ_WRITE");expect(view.effectiveReady).toBe(true);expect(view.strategy?.approvalHistory).toHaveLength(2);
      const manifest=JSON.parse(await readFile(path.join(root,"00_SOURCES/source-manifest.json"),"utf8")) as {sources:{normalization:{normalizedTextRelativePath:string}}[]};const normalized=path.join(root,...manifest.sources[0]!.normalization.normalizedTextRelativePath.split("/"));await writeFile(normalized,"La fuente se ha editado.");expect((await session.projectBible.get(session.snapshot)).status).toBe("STALE");view=await session.adaptationStrategy.get(session.snapshot,workId);expect(view.strategy?.approvalStatus).toBe("APPROVED");expect(view.strategy?.upstreamStatus).toBe("STALE");expect(view.effectiveReady).toBe(false);await expect(session.adaptationStrategy.approve(session.snapshot,workId,"READ_WRITE")).rejects.toMatchObject({code:"BIBLE_STALE"});
      const artifactPath=path.join(root,".studio","adaptation",`${(await import("node:crypto")).createHash("sha256").update(workId,"utf8").digest("hex")}.json`);const persisted=await readFile(artifactPath,"utf8");const readOnly=await openLocalProject(root,{mode:"READ_ONLY"});try{const read=await readOnly.adaptationStrategy.get(readOnly.snapshot,workId);expect(read.strategy?.targetLanguage).toBe("es-MX");expect(read.strategy?.approvalHistory).toHaveLength(2);await expect(readOnly.adaptationStrategy.update(readOnly.snapshot,workId,edited,"READ_ONLY")).rejects.toMatchObject({code:"READ_ONLY"});}finally{await readOnly.close();}expect(await readFile(artifactPath,"utf8")).toBe(persisted);
    }finally{await session.close();}
  },30_000);
});

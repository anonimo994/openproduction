import { afterEach, describe, expect, it } from "vitest";
import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { NarrativeTimelineStore } from "../packages/core/src/infrastructure/narrative-timeline-store.js";

const roots:string[]=[]; const projectId="fixture-project"; const fixed="2026-10-19T12:00:00.000Z";
async function root(){const value=await mkdtemp(path.join(os.tmpdir(),"vertoria-timeline-"));roots.push(value);return value;}
afterEach(async()=>{await Promise.all(roots.splice(0).map((value)=>rm(value,{recursive:true,force:true})));});
describe("Narrative timeline persistence",()=>{
 it("keeps chronological keys independent from repeatable narrative appearances and persists across reopen",async()=>{
  const dir=await root();const rw=new NarrativeTimelineStore(dir,projectId,"READ_WRITE",()=>fixed,()=>"123e4567-e89b-42d3-a456-426614174000");
  const created=await rw.create({title:"Evento manual",chronologicalOrder:30,temporalKind:"ERA",temporalLabel:"Era de prueba",periodLabel:"Periodo sin fecha gregoriana",participantIdentityIds:[],placeIdentityIds:[],appearances:[{appearanceId:"123e4567-e89b-42d3-a456-426614174001",order:2,workId:"obra-a"},{appearanceId:"123e4567-e89b-42d3-a456-426614174002",order:8,workId:"obra-b"}],provenance:["USER_AUTHORED"],editorialStatus:"DRAFT"});
  expect(created.chronologicalOrder).toBe(30);expect(created.appearances.map(item=>item.order)).toEqual([2,8]);
  const reopened=new NarrativeTimelineStore(dir,projectId,"READ_ONLY");expect(await reopened.list()).toEqual([created]);
  await expect(reopened.update(created.eventId,1,{chronologicalOrder:1})).rejects.toMatchObject({code:"READ_ONLY"});
  expect((await new NarrativeTimelineStore(dir,projectId,"READ_WRITE").update(created.eventId,1,{chronologicalOrder:4})).appearances.map(item=>item.order)).toEqual([2,8]);
  await expect(new NarrativeTimelineStore(dir,projectId,"READ_WRITE").update(created.eventId,1,{chronologicalOrder:9})).rejects.toMatchObject({code:"REVISION_CONFLICT"});
  expect(JSON.parse(await readFile(path.join(dir,".studio","narrative-timeline","timeline.json"),"utf8")).entries[0].history).toHaveLength(2);
 });
 it("does not create timeline files on a READ_ONLY empty query and rejects malformed temporal data",async()=>{
  const dir=await root();expect(await new NarrativeTimelineStore(dir,projectId,"READ_ONLY").list()).toEqual([]);await expect(stat(path.join(dir,".studio"))).rejects.toMatchObject({code:"ENOENT"});
  const rw=new NarrativeTimelineStore(dir,projectId,"READ_WRITE");await expect(rw.create({title:"",chronologicalOrder:0,temporalKind:"UNKNOWN",participantIdentityIds:[],placeIdentityIds:[],appearances:[],provenance:[],editorialStatus:"DRAFT"} as never)).rejects.toThrow();
 });
});

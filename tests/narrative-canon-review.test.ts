import { describe, expect, it } from "vitest";
import { NormalizeSource } from "../packages/core/src/application/normalize-source.js";
import { DeterministicNarrativeFactExtractor } from "../packages/core/src/application/deterministic-narrative-fact-extractor.js";
import { NarrativeCanonReviewSchema, NarrativeFactCandidateSchema, NarrativeFactSchema } from "../packages/core/src/domain/narrative-canon-review.js";
import type { ConfirmedNarrativeEntity } from "../packages/core/src/domain/narrative-entities.js";
import type { FactExtractionSource } from "../packages/core/src/application/deterministic-narrative-fact-extractor.js";

const mateo="123e4567-e89b-42d3-a456-426614174000";
const valdora="123e4567-e89b-42d3-a456-426614174001";
const sourceA="SRC_12345678123442348234123456789abc";
function source(sourceId:string,text:string):FactExtractionSource{const normalized=new NormalizeSource().execute({sourceId,format:"TXT",text});return{sourceId,status:"READY",text:normalized.text,normalizedTextSha256:normalized.normalizedTextSha256,normalizationVersion:"1",blocks:normalized.structure.blocks,excludedBlockIds:[]};}
const entities:ConfirmedNarrativeEntity[]=[
  {entityId:mateo,candidateId:"EC_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",workCandidateId:"WORK_1",sourceId:sourceA,displayName:"Mateo",type:"CHARACTER",mentionIds:[],origin:"EXTRACTED",createdAt:"2026-10-08T00:00:00.000Z"},
  {entityId:valdora,candidateId:"EC_bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",workCandidateId:"WORK_1",sourceId:sourceA,displayName:"Valdora",type:"LOCATION",mentionIds:[],origin:"EXTRACTED",createdAt:"2026-10-08T00:00:00.000Z"},
];
function run(...sources:FactExtractionSource[]){return new DeterministicNarrativeFactExtractor().execute("project-test",sources,entities,"a".repeat(64),"2026-10-08T00:00:00.000Z");}
function runWith(sources:FactExtractionSource[],entityList:ConfirmedNarrativeEntity[]){return new DeterministicNarrativeFactExtractor().execute("project-test",sources,entityList,"a".repeat(64),"2026-10-08T00:00:00.000Z");}

describe("M3C narrative facts and evidence",()=>{
  it("extracts explicit age and occupation with exact UTF-16 evidence spans",()=>{
    const text="🙂 Mateo tenía 42 años. Mateo era médico.";const result=run(source(sourceA,text));
    expect(result.factCandidates.map(item=>[item.predicate,item.value])).toEqual([["AGE",{type:"NUMBER",value:42}],["OCCUPATION",{type:"TEXT",value:"médico"}]]);
    for(const evidence of result.evidence)if(evidence.evidenceType==="DIRECT_TEXT")expect(text.slice(evidence.startOffset,evidence.endOffset)).toBe(evidence.surfaceText);
    expect(NarrativeCanonReviewSchema.parse(result)).toEqual(result);
  });

  it("resolves residence to a confirmed entity ID and keeps Unicode exact",()=>{
    const text="Mateo vivía en Valdora.";const result=run(source(sourceA,text));const fact=result.factCandidates.find(item=>item.predicate==="RESIDES_IN")!;
    expect(fact.value).toEqual({type:"ENTITY_REFERENCE",entityId:valdora});const evidence=result.evidence.find(item=>item.evidenceId===fact.evidenceIds[0])!;
    expect(evidence.evidenceType).toBe("DIRECT_TEXT");if(evidence.evidenceType==="DIRECT_TEXT")expect(text.slice(evidence.startOffset,evidence.endOffset)).toBe(evidence.surfaceText);
  });

  it("groups repeated same-value evidence without duplicate claims and creates a reviewable conflict for differing values",()=>{
    const same=run(source(sourceA,"Mateo tenía 42 años.\n\nMateo, de 42 años, llegó."));expect(same.factCandidates).toHaveLength(1);expect(same.factCandidates[0]?.evidenceIds).toHaveLength(2);expect(same.conflicts).toHaveLength(0);
    const conflict=run(source(sourceA,"Mateo tenía 42 años.\n\nMateo tenía 57 años."));expect(conflict.factCandidates).toHaveLength(2);expect(conflict.conflicts).toHaveLength(1);expect(conflict.factCandidates.every(item=>item.status==="CONFLICTING"));
  });

  it("uses only effective assigned entity mentions when M3C consumes the entity projection",()=>{
    const text="Mateo tenía 42 años. Mateo tenía 42 años.";const input=source(sourceA,text);const second=text.lastIndexOf("Mateo");input.allowedEntityMentionOffsets={[mateo]:[second],[valdora]:[]};const result=run(input);expect(result.factCandidates).toHaveLength(1);expect(result.evidence).toHaveLength(1);const evidence=result.evidence[0]!;expect(evidence.evidenceType).toBe("DIRECT_TEXT");if(evidence.evidenceType==="DIRECT_TEXT")expect(evidence.startOffset).toBe(second);
  });

  it("supports explicit FAMILY_HOUSE membership and POWER_ABILITY relations by confirmed identity",()=>{
    const galiel="123e4567-e89b-42d3-a456-426614174010",ashbourne="123e4567-e89b-42d3-a456-426614174011",rebano="123e4567-e89b-42d3-a456-426614174012";
    const sourceIds=[sourceA];const entityList:ConfirmedNarrativeEntity[]=[
      {entityId:galiel,candidateId:"EC_cccccccccccccccccccccccccccccccc",workCandidateId:"WORK_1",sourceId:sourceA,sourceIds,displayName:"Galiel",surfaceForms:["Galiel"],type:"CHARACTER",mentionIds:[],origin:"EXTRACTED",createdAt:"2026-10-08T00:00:00.000Z"},
      {entityId:ashbourne,candidateId:"EC_dddddddddddddddddddddddddddddddd",workCandidateId:"WORK_1",sourceId:sourceA,sourceIds,displayName:"Ashbourne",surfaceForms:["Ashbourne"],type:"FAMILY_HOUSE",mentionIds:[],origin:"EXTRACTED",createdAt:"2026-10-08T00:00:00.000Z"},
      {entityId:rebano,candidateId:"EC_eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee",workCandidateId:"WORK_1",sourceId:sourceA,sourceIds,displayName:"Rebaño",surfaceForms:["Rebaño"],type:"POWER_ABILITY",mentionIds:[],origin:"EXTRACTED",createdAt:"2026-10-08T00:00:00.000Z"},
    ];
    const result=runWith([source(sourceA,"Galiel pertenecía a la Casa Ashbourne. Galiel tenía el poder de Rebaño.")],entityList);
    expect(result.factCandidates.map(item=>[item.predicate,item.value])).toEqual([["HAS_ABILITY",{type:"ENTITY_REFERENCE",entityId:rebano}],["MEMBER_OF",{type:"ENTITY_REFERENCE",entityId:ashbourne}]]);
    expect(result.factCandidates.every(item=>item.status==="EXPLICIT_CANON")).toBe(true);
  });

  it("keeps draft-only chapter claims out of active conflicts and retains editorial provenance",()=>{
    const active=source(sourceA,"Mateo tenía 42 años.");
    const draft=source("SRC_12345678123442348234123456789abd","Mateo tenía 57 años.");
    const chapter={chapterId:"CH011",sourceStatus:"WORKING_DRAFT",canonStatus:"REVIEW_REQUIRED",activeCanon:false,recordKind:"chapter" as const};
    draft.sourceEditorial=chapter;
    const entityList=entities.map(entity=>({...entity,sourceIds:[sourceA,draft.sourceId]}));
    const result=runWith([active,draft],entityList);
    const draftFact=result.factCandidates.find(item=>item.value.type==="NUMBER"&&item.value.value===57)!;
    expect(draftFact.canonEligibility).toBe("DRAFT_SOURCE_ONLY");
    expect(draftFact.status).toBe("EXPLICIT_CANON");
    expect(result.conflicts).toHaveLength(0);
    const evidence=result.evidence.find(item=>item.evidenceType==="DIRECT_TEXT"&&item.sourceId===draft.sourceId)!;
    expect(evidence).toMatchObject({sourceEditorial:chapter});
  });

  it("does not infer from headings or incidental descriptions and validates value/status schemas",()=>{
    const text="# Mateo, el traidor\n\nMateo parecía cansado.";const normalized=new NormalizeSource().execute({sourceId:sourceA,format:"MARKDOWN",text});const input={sourceId:sourceA,status:"READY",text:normalized.text,blocks:normalized.structure.blocks,excludedBlockIds:normalized.structure.blocks.filter(block=>block.kind==="HEADING").map(block=>block.blockId)} satisfies FactExtractionSource;
    expect(run(input).factCandidates).toEqual([]);
    expect(()=>NarrativeFactCandidateSchema.parse({})).toThrow();expect(()=>NarrativeFactSchema.parse({})).toThrow();
  });
});

import { createHash } from "node:crypto";
import { BIBLE_VERSION, ProjectBibleSchema, type ProjectBible } from "../domain/project-bible.js";
import type { ProjectDiscovery } from "../domain/project-discovery.js";
import type { NarrativeEntityExtraction } from "../domain/narrative-entities.js";
import type { NarrativeCanonReview } from "../domain/narrative-canon-review.js";

export type BibleSnapshotInput = { status: string; version?: string; checksum?: string };
const sha=(text:string)=>createHash("sha256").update(text,"utf8").digest("hex");

/** Deterministic projection of already reviewed M3 artifacts; it never interprets source prose. */
export function buildProjectBible(input:{projectId:string;generatedAt:string;discoveryState:BibleSnapshotInput;discovery?:ProjectDiscovery;entityState:BibleSnapshotInput;entities?:NarrativeEntityExtraction;canonState:BibleSnapshotInput;canon?:NarrativeCanonReview}):ProjectBible {
  const {discovery,entities,canon}=input;
  const confirmed=entities?.confirmedEntities??[];
  const entityCandidates=new Map((entities?.candidates??[]).map(item=>[item.candidateId,item]));
  const candidates=new Map((canon?.factCandidates??[]).map(item=>[item.factCandidateId,item]));
  const refs=(canon?.confirmedFacts??[]).map(f=>({factId:f.factId,subjectEntityId:f.subjectEntityId,predicate:f.predicate,...(f.customPredicate?{customPredicate:f.customPredicate}:{}),value:f.value,status:f.status,confidence:f.confidence,evidenceIds:f.evidenceIds,reviewStatus:f.reviewStatus,origin:f.origin,...(f.conflictId?{conflictId:f.conflictId}:{}),...(f.rationale?{rationale:f.rationale}:{})}));
  const candidateRefs=(canon?.factCandidates??[]).filter(f=>f.reviewStatus!="REJECTED"&&!canon?.confirmedFacts.some(x=>x.sourceCandidateId===f.factCandidateId)).map(f=>({candidateId:f.factCandidateId,subjectEntityId:f.subjectEntityId,predicate:f.predicate,...(f.customPredicate?{customPredicate:f.customPredicate}:{}),value:f.value,status:f.status,confidence:f.confidence,evidenceIds:f.evidenceIds,reviewStatus:f.reviewStatus,origin:f.origin,...(f.conflictId?{conflictId:f.conflictId}:{}),...(f.reviewMetadata?.rationale?{rationale:f.reviewMetadata.rationale}:{})}));
  const allRefs=[...refs,...candidateRefs];
  const mentionById=new Map((entities?.mentions??[]).map(mention=>[mention.mentionId,mention]));
  const entries=confirmed.map(entity=>{
    const candidate=entityCandidates.get(entity.candidateId);
    const sourceIds=[...new Set(entity.mentionIds.map(id=>mentionById.get(id)?.sourceId).filter((id):id is string=>Boolean(id)))].sort();
    const work=discovery?.reviewedWorks?.find(item=>item.sourceIds.some(id=>sourceIds.includes(id)));
    const facts=allRefs.filter(f=>f.subjectEntityId===entity.entityId);
    const select=(status:string)=>facts.filter(f=>f.status===status);
    return {entityId:entity.entityId,displayName:entity.displayName,entityType:entity.type,confirmedAliases:[...new Set([...(entity.surfaceForms??[]),...(candidate?.aliasCandidates.filter(a=>a.reviewStatus==="ACCEPTED").map(a=>a.alias)??[])])].sort(),workIds:work?[work.workId]:[entity.workCandidateId],sourceIds,mentionCount:entity.mentionIds.length,confirmedFacts:refs.filter(f=>f.subjectEntityId===entity.entityId),inferredFacts:select("INFERRED"),ambiguousFacts:select("AMBIGUOUS"),conflictingFacts:select("CONFLICTING")};
  }).sort((a,b)=>a.displayName.localeCompare(b.displayName)||a.entityId.localeCompare(b.entityId));
  const acceptedWorkIds=new Set([...(discovery?.workCandidates??[]).filter(w=>w.reviewStatus==="ACCEPTED").map(w=>w.workCandidateId),...(discovery?.reviewedWorks??[]).map(w=>w.workId)]);
  const workIds=new Set<string>([...acceptedWorkIds,...confirmed.map(e=>e.workCandidateId).filter(id=>!discovery?.workCandidates.some(w=>w.workCandidateId===id))]);
  const works=[...workIds].sort().map(workId=>{
    const reviewedWork=discovery?.reviewedWorks?.find(w=>w.workId===workId);
    const work=discovery?.workCandidates.find(w=>w.workCandidateId===workId&&w.reviewStatus==="ACCEPTED");
    const title=reviewedWork?.title??(work?.titleCandidateId?discovery?.titleCandidates.find(t=>t.titleCandidateId===work.titleCandidateId&&t.reviewStatus==="ACCEPTED")?.title:null);
    const sourceIds=[...new Set([...(reviewedWork?.sourceIds??[]),...(work?.sourceIds??[]),...confirmed.filter(e=>e.workCandidateId===workId).map(e=>e.sourceId)])].sort();
    const structure=(discovery?.structureCandidates??[]).filter(s=>s.reviewStatus==="ACCEPTED"&&sourceIds.includes(s.sourceId)).map(s=>({candidateId:s.candidateId,sourceId:s.sourceId,type:s.type,label:s.labelText,level:s.level,...(s.parentCandidateId?{parentCandidateId:s.parentCandidateId}:{})})).sort((a,b)=>a.sourceId.localeCompare(b.sourceId)||a.level-b.level||a.candidateId.localeCompare(b.candidateId));
    const entityIds=entries.filter(e=>e.workIds.includes(workId)).map(e=>e.entityId);
    const openConflictIds=(canon?.conflicts??[]).filter(c=>c.status==="OPEN"&&entityIds.includes(c.subjectEntityId)).map(c=>c.conflictId).sort();
    return {workId,title,sourceIds,discoveryStatus:(input.discoveryState.status==="READY"||input.discoveryState.status==="PARTIAL"||input.discoveryState.status==="STALE"?input.discoveryState.status:"NOT_DISCOVERED") as "READY"|"PARTIAL"|"STALE"|"NOT_DISCOVERED",structureSummary:structure,entityIds,openConflictIds};
  });
  const conflicts=(canon?.conflicts??[]).map(c=>({conflictId:c.conflictId,subjectEntityId:c.subjectEntityId,predicate:c.predicate,factCandidateIds:c.factCandidateIds,status:c.status,reason:c.reason,...(c.resolution?.selectedFactCandidateId?{selectedFactCandidateId:c.resolution.selectedFactCandidateId}:{}),...(c.resolution?.rationale?{rationale:c.resolution.rationale}:{})}));
  const issues:ProjectBible["issues"]=[];
  const pendingEntities=(entities?.candidates??[]).filter(c=>c.reviewStatus==="UNREVIEWED");if(pendingEntities.length)issues.push({issueId:"entity-review-summary",kind:"ENTITY_REVIEW",label:`${pendingEntities.length} entidades pendientes`,candidateId:pendingEntities[0]?.candidateId});
  for(const f of canon?.factCandidates??[])if(f.reviewStatus==="UNREVIEWED")issues.push({issueId:`fact:${f.factCandidateId}`,kind:"FACT_REVIEW",label:"Hecho pendiente de revisión",candidateId:f.factCandidateId});
  const pendingEntityAmbiguities=(entities?.ambiguities??[]).filter(a=>a.reviewStatus==="UNREVIEWED");if(pendingEntityAmbiguities.length)issues.push({issueId:"entity-ambiguity-summary",kind:"ENTITY_AMBIGUITY",label:`${pendingEntityAmbiguities.length} ambigüedades por revisar`});
  for(const a of canon?.ambiguities??[])issues.push({issueId:`fact-ambiguity:${a.ambiguityId}`,kind:"FACT_AMBIGUITY",label:"Ambigüedad de canon"});
  for(const c of conflicts.filter(x=>x.status==="OPEN"))issues.push({issueId:`conflict:${c.conflictId}`,kind:"OPEN_CONFLICT",label:"Conflicto de canon abierto",entityId:c.subjectEntityId});
  for(const [key,state] of [["discovery",input.discoveryState],["entities",input.entityState],["canon",input.canonState]] as const)if(state.status==="STALE")issues.push({issueId:`stale:${key}`,kind:"STALE_INPUT",label:"Una entrada de la Biblia está desactualizada"});
  const counts=(type:string)=>entries.filter(e=>e.entityType===type).length;
  const bible={schemaVersion:"1" as const,bibleId:`BIB_${sha(`${input.projectId}:${BIBLE_VERSION}`).slice(0,32)}`,projectId:input.projectId,bibleVersion:BIBLE_VERSION,generatedAt:input.generatedAt,inputSnapshots:{bibleVersion:BIBLE_VERSION,discoveryStatus:input.discoveryState.status as "READY"|"PARTIAL"|"STALE"|"NOT_DISCOVERED",...(input.discoveryState.version?{discoveryVersion:input.discoveryState.version}:{}),...(input.discoveryState.checksum?{discoverySha256:input.discoveryState.checksum}:{}),entityStatus:input.entityState.status as "READY"|"PARTIAL"|"STALE"|"NOT_EXTRACTED",...(input.entityState.version?{entityVersion:input.entityState.version}:{}),...(input.entityState.checksum?{entitySha256:input.entityState.checksum}:{}),canonStatus:input.canonState.status as "READY"|"PARTIAL"|"STALE"|"NOT_EXTRACTED",...(input.canonState.version?{canonVersion:input.canonState.version}:{}),...(input.canonState.checksum?{canonSha256:input.canonState.checksum}:{})},status:issues.length?"PARTIAL" as const:"READY" as const,works,entityEntries:entries,openConflicts:conflicts.filter(c=>c.status==="OPEN"),conflictHistory:conflicts.filter(c=>c.status!=="OPEN"),ambiguities:candidateRefs.filter(f=>f.status==="AMBIGUOUS"),issues,statistics:{sources:new Set(works.flatMap(w=>w.sourceIds)).size,entities:entries.length,characters:counts("CHARACTER"),locations:counts("LOCATION"),organizations:counts("ORGANIZATION"),creatures:counts("CREATURE"),objects:counts("OBJECT"),unknownEntities:counts("UNKNOWN"),confirmedFacts:refs.filter(f=>f.status==="EXPLICIT_CANON"||f.status==="USER_CONFIRMED").length,inferredFacts:refs.filter(f=>f.status==="INFERRED").length,ambiguousFacts:allRefs.filter(f=>f.status==="AMBIGUOUS").length,openConflicts:conflicts.filter(c=>c.status==="OPEN").length,pendingEntityReviews:pendingEntities.length,pendingEntityAmbiguities:pendingEntityAmbiguities.length,pendingFactReviews:issues.filter(i=>i.kind==="FACT_REVIEW").length}};
  return ProjectBibleSchema.parse(bible);
}

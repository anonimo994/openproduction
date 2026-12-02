import { createHash, randomUUID } from "node:crypto";
import { lstat, mkdir, open, readFile, realpath, rename, rm } from "node:fs/promises";
import path from "node:path";
import { DISCOVERY_VERSION, ProjectDiscoverySchema, type DiscoveryEvidence, type ProjectDiscovery } from "../domain/project-discovery.js";
import { DeterministicProjectDiscoveryAnalyzer } from "../application/deterministic-project-discovery-analyzer.js";
import type { ProjectSnapshot } from "../domain/model.js";
import type { LocalSourceLibrary } from "./sources/local-source-library.js";

export class ProjectDiscoveryStore {
  private readonly root: string;
  constructor(projectRoot:string, private readonly sources:LocalSourceLibrary, private readonly clock:()=>string=()=>new Date().toISOString()) { this.root=path.resolve(projectRoot); }
  async get(snapshot:ProjectSnapshot):Promise<{status:"NOT_DISCOVERED"|"STALE"|"READY"|"PARTIAL"; sourceCount:number; normalizedSourceCount:number; discovery?:ProjectDiscovery}> {
    const inputs=await this.sources.discoveryInputs();
    const discovery=await this.read(); if(!discovery)return {status:"NOT_DISCOVERED",sourceCount:inputs.length,normalizedSourceCount:inputs.filter((input)=>input.status==="READY").length};
    const fresh=discovery.discoveryVersion===DISCOVERY_VERSION&&discovery.sourceSnapshots.every((snap)=>{const input=inputs.find((i)=>i.source.sourceId===snap.sourceId);return Boolean(input)&&input!.status===snap.normalizationStatus&&input!.source.normalization?.normalizedTextSha256===snap.normalizedTextSha256&&input!.source.normalization?.normalizationVersion===snap.normalizationVersion;})&&inputs.length===discovery.sourceSnapshots.length;
    return {status:fresh?discovery.status:"STALE",sourceCount:inputs.length,normalizedSourceCount:inputs.filter((input)=>input.status==="READY").length,discovery};
  }
  async run(snapshot:ProjectSnapshot):Promise<ProjectDiscovery> {
    const inputs=await this.sources.discoveryInputs();
    if(!inputs.length)throw new ProjectDiscoveryError("NO_SOURCES","No hay fuentes narrativas para analizar.");
    if(!inputs.some((input)=>input.status==="READY"&&input.text!==undefined))throw new ProjectDiscoveryError("NO_NORMALIZED_SOURCES","No hay fuentes normalizadas disponibles.");
    const data=inputs.map(({source,status,text,structure})=>({sourceId:source.sourceId,displayName:source.displayName,format:source.format,status,...(text!==undefined?{text}:{}),...(source.normalization?.normalizationVersion?{normalizationVersion:source.normalization.normalizationVersion}:{}),...(source.normalization?.normalizedTextSha256?{normalizedTextSha256:source.normalization.normalizedTextSha256}:{}),...(source.provenance?{provenance:source.provenance as unknown as Record<string,unknown>}:{}),blocks:structure?.blocks??[]}));
    const projectId=snapshot.metadata.projectId??`legacy-${createHash("sha256").update(snapshot.metadata.name).digest("hex").slice(0,16)}`;
    const fresh=new DeterministicProjectDiscoveryAnalyzer().execute(projectId,data,this.clock());
    const previous=await this.read();
    if(previous) { preserveReviews(previous,fresh); fresh.reviewedWorks=previous.reviewedWorks; fresh.discoveryId=`DISC_${createHash("sha256").update(JSON.stringify({...fresh,discoveryId:undefined,generatedAt:undefined})).digest("hex").slice(0,32)}`; }
    const validated=ProjectDiscoverySchema.parse(fresh);
    await this.write(validated);
    return validated;
  }
  async review(candidateId:string,decision:"ACCEPTED"|"REJECTED"):Promise<ProjectDiscovery> {
    const discovery=await this.read(); if(!discovery)throw new ProjectDiscoveryError("DISCOVERY_NOT_FOUND","No hay un análisis para revisar.");
    const inputs=await this.sources.discoveryInputs();
    const stale=discovery.discoveryVersion!==DISCOVERY_VERSION||discovery.sourceSnapshots.length!==inputs.length||discovery.sourceSnapshots.some((snap)=>{const input=inputs.find((item)=>item.source.sourceId===snap.sourceId);return !input||input.status!==snap.normalizationStatus||input.source.normalization?.normalizedTextSha256!==snap.normalizedTextSha256||input.source.normalization?.normalizationVersion!==snap.normalizationVersion;});
    if(stale)throw new ProjectDiscoveryError("DISCOVERY_STALE","El análisis está desactualizado; vuelve a analizar antes de revisar.");
    const collections=[discovery.workCandidates,discovery.titleCandidates,discovery.sourceRoleCandidates,discovery.structureCandidates];
    const candidate=collections.flat().find((item)=>item.candidateId===candidateId);
    if(!candidate)throw new ProjectDiscoveryError("CANDIDATE_NOT_FOUND","El candidato ya no está disponible.");
    candidate.reviewStatus=decision; await this.write(discovery); return discovery;
  }
  async confirmWork(input:{title:string;titleCandidateId?:string;sourceIds:string[];divisionCandidateIds:string[]}):Promise<ProjectDiscovery>{
    const discovery=await this.read();if(!discovery)throw new ProjectDiscoveryError("DISCOVERY_NOT_FOUND","No hay un análisis para revisar.");
    const inputs=await this.sources.discoveryInputs();const stale=discovery.discoveryVersion!==DISCOVERY_VERSION||discovery.sourceSnapshots.length!==inputs.length||discovery.sourceSnapshots.some(saved=>{const current=inputs.find(item=>item.source.sourceId===saved.sourceId);return !current||current.status!==saved.normalizationStatus||current.source.normalization?.normalizedTextSha256!==saved.normalizedTextSha256||current.source.normalization?.normalizationVersion!==saved.normalizationVersion;});if(stale)throw new ProjectDiscoveryError("DISCOVERY_STALE","El análisis está desactualizado; vuelve a analizar antes de confirmar una obra.");
    const title=input.title.trim();if(!title||!input.sourceIds.length||new Set(input.sourceIds).size!==input.sourceIds.length)throw new ProjectDiscoveryError("INVALID_WORK_REVIEW","Indica un título y una lista ordenada de Sources sin duplicados.");
    if(input.sourceIds.some(id=>!discovery.sourceSnapshots.some(s=>s.sourceId===id&&s.normalizationStatus==="READY")))throw new ProjectDiscoveryError("INVALID_WORK_REVIEW","Cada Source debe estar disponible en el análisis actual.");
    if(discovery.reviewedWorks?.some(work=>work.sourceIds.some(id=>input.sourceIds.includes(id))))throw new ProjectDiscoveryError("SOURCE_ALREADY_ASSIGNED","Un Source seleccionado ya pertenece a una obra confirmada.");
    if(input.titleCandidateId&&!discovery.titleCandidates.some(item=>item.titleCandidateId===input.titleCandidateId))throw new ProjectDiscoveryError("INVALID_WORK_REVIEW","El título candidato ya no está disponible.");
    if(input.divisionCandidateIds.some(id=>!discovery.structureCandidates.some(item=>item.candidateId===id&&input.sourceIds.includes(item.sourceId))))throw new ProjectDiscoveryError("INVALID_WORK_REVIEW","Una división seleccionada no pertenece a los Sources elegidos.");
    const snapshots=input.sourceIds.map(sourceId=>{const item=discovery.sourceSnapshots.find(s=>s.sourceId===sourceId)!;return {sourceId,...(item.normalizedTextSha256?{normalizedTextSha256:item.normalizedTextSha256}:{}),...(item.normalizationVersion?{normalizationVersion:item.normalizationVersion}:{})};});
    const workId=`WORKR_${createHash("sha256").update(`${title.normalize("NFC").trim()}|${input.sourceIds.join("|")}|${snapshots.map(s=>s.normalizedTextSha256??"").join("|")}`).digest("hex").slice(0,32)}`;
    discovery.reviewedWorks=[...(discovery.reviewedWorks??[]),{workId,title,titleOrigin:input.titleCandidateId?"CANDIDATE":"USER_PROVIDED",...(input.titleCandidateId?{titleCandidateId:input.titleCandidateId}:{}),sourceIds:[...input.sourceIds],divisionCandidateIds:[...input.divisionCandidateIds],sourceSnapshots:snapshots,confirmedAt:this.clock(),actor:"USER",reviewStatus:"USER_CONFIRMED"}];
    if(input.titleCandidateId)discovery.titleCandidates.find(item=>item.titleCandidateId===input.titleCandidateId)!.reviewStatus="ACCEPTED";
    await this.write(ProjectDiscoverySchema.parse(discovery));return discovery;
  }
  private async read():Promise<ProjectDiscovery|undefined> {
    const target=path.join(this.root,".studio","discovery","latest.json");
    try {
      const info=await lstat(target); const rootReal=await realpath(this.root); const dir=path.dirname(target); const dirInfo=await lstat(dir);
      if(!info.isFile()||info.isSymbolicLink()||!dirInfo.isDirectory()||dirInfo.isSymbolicLink()||!inside(rootReal,await realpath(target)))throw new Error("unsafe discovery artifact");
      const parsed=ProjectDiscoverySchema.safeParse(JSON.parse(await readFile(target,"utf8")) as unknown);if(!parsed.success)throw new Error("invalid discovery schema");
      const sourceInputs=await this.sources.discoveryInputs();
      for(const candidate of [...parsed.data.workCandidates,...parsed.data.titleCandidates,...parsed.data.sourceRoleCandidates,...parsed.data.structureCandidates]){
        const evidenceItems=Array.isArray(candidate.evidence)?candidate.evidence:[candidate.evidence];
        for(const evidence of evidenceItems){
          const input=sourceInputs.find((item)=>item.source.sourceId===evidence.sourceId);
          if(!input)throw new Error("discovery evidence references unknown source");
          if(isMetadataEvidence(evidence)){if(input.source.displayName!==evidence.value)throw new Error("discovery metadata evidence does not match source");continue;}
          const snap=parsed.data.sourceSnapshots.find((item)=>item.sourceId===evidence.sourceId);
          if(input.status!=="READY"||snap?.normalizedTextSha256!==input.source.normalization?.normalizedTextSha256)continue;
          const block=input.structure?.blocks.find((item)=>item.blockId===evidence.blockId);
          if(!input.text||!block||JSON.stringify(block.locator)!==JSON.stringify(evidence.locator)||input.text.slice(block.startOffset,block.endOffset)!==evidence.snippet)throw new Error("discovery evidence does not match normalized source");
        }
      }
      return parsed.data;
    }
    catch(error){if(isMissing(error))return undefined;throw new ProjectDiscoveryError("INVALID_DISCOVERY","El archivo de descubrimiento no es válido y no fue modificado.");}
  }
  private async write(discovery:ProjectDiscovery):Promise<void> {
    const rootReal=await realpath(this.root); const dir=path.join(this.root,".studio","discovery"); await mkdir(dir,{recursive:true}); const info=await lstat(dir);if(!info.isDirectory()||info.isSymbolicLink()||!inside(rootReal,await realpath(dir)))throw new ProjectDiscoveryError("INVALID_DISCOVERY_PATH","La carpeta de descubrimiento no es segura.");
    const target=path.join(dir,"latest.json"),temp=`${target}.tmp-${randomUUID()}`; const handle=await open(temp,"wx");try{await handle.writeFile(`${JSON.stringify(discovery,null,2)}\n`,"utf8");await handle.sync();}finally{await handle.close();}try{try{const current=await lstat(target);if(current.isSymbolicLink()||!current.isFile())throw new Error("invalid target");}catch(error){if(!isMissing(error))throw error;}await rename(temp,target);}catch(error){await rm(temp,{force:true}).catch(()=>undefined);throw error;}
  }
}
export class ProjectDiscoveryError extends Error { constructor(readonly code:string,message:string){super(message);this.name="ProjectDiscoveryError";} }
function preserveReviews(previous:ProjectDiscovery,next:ProjectDiscovery){for(const collection of ["workCandidates","titleCandidates","sourceRoleCandidates","structureCandidates"] as const){const decisions=new Map(previous[collection].map((item)=>[item.candidateId,item.reviewStatus]));for(const item of next[collection])item.reviewStatus=decisions.get(item.candidateId)??"UNREVIEWED";}}
function isMetadataEvidence(value:DiscoveryEvidence):value is Extract<DiscoveryEvidence,{evidenceType:"SOURCE_METADATA"}>{return "evidenceType" in value&&value.evidenceType==="SOURCE_METADATA";}
function inside(root:string,target:string){const rel=path.relative(root,target);return rel===""||(!rel.startsWith(`..${path.sep}`)&&rel!==".."&&!path.isAbsolute(rel));}
function isMissing(error:unknown){return typeof error==="object"&&error!==null&&"code" in error&&(error as NodeJS.ErrnoException).code==="ENOENT";}

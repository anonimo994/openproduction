import { createHash } from "node:crypto";
import { DISCOVERY_VERSION, type ProjectDiscovery, type DiscoverySource } from "../domain/project-discovery.js";

const hash = (value: string) => createHash("sha256").update(value).digest("hex");
const id = (value: string) => `DC_${hash(value).slice(0, 32)}`;
const headingText = (text: string) => text.replace(/^#{1,6}\s+/, "").trim();

/** Structural-only analyzer: source text is treated strictly as data. */
export class DeterministicProjectDiscoveryAnalyzer {
  execute(projectId: string, sources: DiscoverySource[], generatedAt: string): ProjectDiscovery {
    const usable = sources.filter((source) => source.status === "READY" && source.text !== undefined);
    const titleCandidates: ProjectDiscovery["titleCandidates"] = [];
    const structureCandidates: ProjectDiscovery["structureCandidates"] = [];
    const sourceRoleCandidates: ProjectDiscovery["sourceRoleCandidates"] = [];
    const workCandidates: ProjectDiscovery["workCandidates"] = [];
    const snapshots = sources.map((s) => ({ sourceId:s.sourceId, displayName:s.displayName, format:s.format, normalizationStatus:s.status, ...(s.normalizedTextSha256 ? {normalizedTextSha256:s.normalizedTextSha256}:{}), ...(s.normalizationVersion ? {normalizationVersion:s.normalizationVersion}:{}), ...(s.provenance ? {provenance:s.provenance}:{}), blockCount:s.blocks.length, characterCount:s.text?.length ?? 0 }));
    for (const source of usable) {
      const text = source.text!;
      const headingBlocks = source.blocks.filter((block) => block.kind === "HEADING");
      const explicitTitles = source.format === "MARKDOWN" ? headingBlocks.filter((block) => block.locator.headingLevel === 1 && detect(headingText(text.slice(block.startOffset,block.endOffset)),true)?.type === "SECTION") : [];
      const first = source.blocks[0];
      const firstText=first?text.slice(first.startOffset,first.endOffset).trim():"";
      const weakTitle = explicitTitles.length===0 && first && first.kind !== "HEADING" && !detect(headingText(firstText),false) && firstText.length <= 80 && !/[.!?]$/.test(firstText);
      const titleBlocks = explicitTitles.length ? explicitTitles : weakTitle && first ? [first] : [];
      const chosenTitle = titleBlocks[0];
      for(const titleBlock of titleBlocks) {
        const title = headingText(text.slice(titleBlock.startOffset, titleBlock.endOffset));
        const candidateId = id(`${source.sourceId}|title|${titleBlock.blockId}|${title}`);
        titleCandidates.push({ candidateId, titleCandidateId:candidateId, sourceId:source.sourceId, title, confidence:explicitTitles.length ? 0.98 : 0.45, method:explicitTitles.length ? "EXPLICIT_MARKDOWN_HEADING" : "FIRST_BLOCK_CANDIDATE", reasons:[explicitTitles.length ? "Heading Markdown de nivel 1 explícito." : "Bloque inicial breve; candidato débil, requiere revisión."], evidence:evidence(source, titleBlock, text), reviewStatus:"UNREVIEWED" });
      }
      for (const block of source.blocks) {
        const raw = text.slice(block.startOffset, block.endOffset).trim();
        const label = headingText(raw);
        const detected = detect(label, block.kind === "HEADING");
        if (titleBlocks.some((titleBlock)=>block.blockId===titleBlock.blockId) && detected?.type === "SECTION") continue;
        if (!detected) continue;
        const candidateId = id(`${source.sourceId}|structure|${block.blockId}|${detected.type}|${label}`);
        structureCandidates.push({ candidateId, sourceId:source.sourceId, type:detected.type, labelText:label, ...(detected.ordinal !== undefined ? {ordinalCandidate:detected.ordinal}:{}), level: typeof block.locator.headingLevel === "number" ? block.locator.headingLevel : 1, startBlockId:block.blockId, startOffset:block.startOffset, confidence:detected.explicit ? 0.98 : 0.82, method:detected.explicit ? "EXPLICIT_MARKDOWN_HEADING" : "TEXT_PATTERN", reasons:[detected.explicit ? "Heading Markdown explícito con patrón estructural reconocido." : "Patrón estructural conservador en el texto del bloque."], evidence:evidence(source, block, text), reviewStatus:"UNREVIEWED" });
      }
      sourceRoleCandidates.push(sourceRole(source, structureCandidates.filter((candidate)=>candidate.sourceId===source.sourceId), text));
      const evidenceBlock = chosenTitle ?? first;
      if (evidenceBlock) workCandidates.push({ candidateId:id(`${source.sourceId}|work`), workCandidateId:`WORK_${hash(source.sourceId).slice(0,32)}`, ...(titleCandidates.find((t)=>t.sourceId===source.sourceId) ? {titleCandidateId:titleCandidates.find((t)=>t.sourceId===source.sourceId)!.titleCandidateId}:{}), sourceIds:[source.sourceId], confidence:0.55, method:"SINGLE_SOURCE_CANDIDATE", reasons:["Fuente narrativa considerada por separado; no se fusiona con otras fuentes."], evidence:evidence(source,evidenceBlock,text), reviewStatus:"UNREVIEWED" });
    }
    structureCandidates.sort((a,b)=>a.sourceId.localeCompare(b.sourceId)||a.startOffset-b.startOffset);
    for (let i=0;i<structureCandidates.length;i++) { const current=structureCandidates[i]!; const previous=structureCandidates.slice(0,i).reverse().find((item)=>item.sourceId===current.sourceId&&item.level<current.level);if(previous)current.parentCandidateId=previous.candidateId;const next=structureCandidates.slice(i+1).find((item)=>item.sourceId===current.sourceId&&item.level===current.level); if(next){current.endBlockId=next.startBlockId;current.endOffset=next.startOffset;} else { const source=usable.find((s)=>s.sourceId===current.sourceId)!; current.endOffset=source.text!.length; } }
    const ambiguities: ProjectDiscovery["ambiguities"] = [];
    for (const source of sources.filter((s)=>s.status!=="READY")) ambiguities.push({ambiguityId:`AMB_${hash(`unavailable|${source.sourceId}`).slice(0,32)}`,code:"UNAVAILABLE_SOURCE",sourceIds:[source.sourceId],candidateIds:[],message:`Fuente omitida: ${source.status}.`});
    for(const sourceId of new Set(titleCandidates.map((c)=>c.sourceId))){const titles=titleCandidates.filter((c)=>c.sourceId===sourceId);if(titles.length>1)ambiguities.push({ambiguityId:`AMB_${hash(`titles|${sourceId}|${titles.map((c)=>c.candidateId).join("|")}`).slice(0,32)}`,code:"MULTIPLE_TITLE_CANDIDATES",sourceIds:[sourceId],candidateIds:titles.map((c)=>c.candidateId),message:"Hay varios headings de nivel 1; no se selecciona un título definitivo."});}
    for (const sourceId of new Set(structureCandidates.map((c)=>c.sourceId))) {
      const chapters=structureCandidates.filter((c)=>c.sourceId===sourceId&&c.type==="CHAPTER"&&c.ordinalCandidate!==undefined);
      const nums=chapters.map((c)=>c.ordinalCandidate!);
      if(nums.some((n,i)=>i>0&&n>nums[i-1]!+1)) ambiguities.push({ambiguityId:`AMB_${hash(`numbering|${sourceId}|${nums.join(",")}`).slice(0,32)}`,code:"NON_SEQUENTIAL_NUMBERING",sourceIds:[sourceId],candidateIds:chapters.map(c=>c.candidateId),message:"La numeración observada no es secuencial; puede ser intencional."});
    }
    const base={schemaVersion:"1" as const, projectId, discoveryVersion:DISCOVERY_VERSION, generatedAt, status:sources.some(s=>s.status!=="READY")?"PARTIAL" as const:"READY" as const, sourceSnapshots:snapshots, workCandidates,titleCandidates,sourceRoleCandidates,structureCandidates,ambiguities};
    return { ...base, discoveryId:`DISC_${hash(JSON.stringify({...base,generatedAt:undefined})).slice(0,32)}` };
  }
}
function evidence(source: DiscoverySource, block: DiscoverySource["blocks"][number], text: string) { return {sourceId:source.sourceId,blockId:block.blockId,locator:block.locator,snippet:text.slice(block.startOffset,block.endOffset)}; }
function sourceRole(source:DiscoverySource, divisions:ProjectDiscovery["structureCandidates"], text:string):ProjectDiscovery["sourceRoleCandidates"][number] {
  const normalized=source.displayName.normalize("NFD").replace(/[\u0300-\u036f]/g,"").replace(/[_-]+/g," ").toLowerCase();
  const metadata={evidenceType:"SOURCE_METADATA" as const,sourceId:source.sourceId,field:"displayName" as const,value:source.displayName};
  const blockEvidence=divisions.filter((item)=>item.type==="PROLOGUE"||item.type==="CHAPTER"||item.type==="EPILOGUE").slice(0,3).flatMap((division)=>{const block=source.blocks.find((item)=>item.blockId===division.startBlockId);return block&&source.text!==undefined?[evidence(source,block,text)]:[];});
  const hasNotes=/\b(notes?|notas?)\b/.test(normalized);
  const adaptationCue=/\b(guion(?: cinematografico)?|screenplays?|adaptacion|adaptation|teleplays?)\b/.test(normalized)||(/\bscripts?\b/.test(normalized)&&!hasNotes);
  const supplementalCue=/\b(bible|biblia|outline|escaleta|notes?|notas?)\b/.test(normalized);
  const referenceCue=/\b(reference|referencia|references|referencias)\b/.test(normalized);
  const primaryNameCue=/\b(novela|novel|manuscript|manuscrito|book|libro)\b/.test(normalized);
  const prologue=divisions.some((item)=>item.type==="PROLOGUE"), epilogue=divisions.some((item)=>item.type==="EPILOGUE"), chapters=divisions.filter((item)=>item.type==="CHAPTER").length;
  const completeNarrativeStructure=prologue&&epilogue&&chapters>=2;
  let role:ProjectDiscovery["sourceRoleCandidates"][number]["role"]="UNKNOWN",confidence=0.5,method="SOURCE_INVENTORY",reasons=["No hay evidencia suficiente para proponer un rol más específico."];
  if(adaptationCue){role="ADAPTATION";confidence=primaryNameCue?0.76:0.78;method=completeNarrativeStructure?"SOURCE_METADATA_AND_STRUCTURE":"SOURCE_METADATA";reasons=[`El nombre de la fuente contiene una señal de adaptación (${source.displayName}).`];if(completeNarrativeStructure)reasons.push("La fuente también conserva prólogo, varios capítulos y epílogo; la señal de adaptación prevalece.");}
  else if(referenceCue){role="REFERENCE";confidence=0.72;method="SOURCE_METADATA";reasons=["El nombre de la fuente indica material de referencia."];}
  else if(supplementalCue){role="SUPPLEMENTAL";confidence=0.7;method="SOURCE_METADATA";reasons=["El nombre de la fuente indica notas o material complementario."];}
  else if(primaryNameCue&&completeNarrativeStructure){role="PRIMARY_NARRATIVE";confidence=0.92;method="SOURCE_METADATA_AND_STRUCTURE";reasons=["El nombre sugiere una novela/libro y hay prólogo, varios capítulos y epílogo."];}
  else if(primaryNameCue){role="PRIMARY_NARRATIVE";confidence=0.76;method="SOURCE_METADATA";reasons=["El nombre de la fuente contiene una señal narrativa positiva; requiere confirmación humana."];}
  else if(completeNarrativeStructure){role="PRIMARY_NARRATIVE";confidence=0.84;method="EXPLICIT_STRUCTURE";reasons=["La fuente tiene prólogo, varios capítulos y epílogo, sin señales de guion o material auxiliar."];}
  const ev=(role==="PRIMARY_NARRATIVE"||role==="ADAPTATION")&&completeNarrativeStructure&&blockEvidence.length? [metadata,...blockEvidence]:[metadata];
  const candidateId=id(`${source.sourceId}|role|${role}|${method}|${ev.map((item)=>"evidenceType" in item?item.evidenceType+item.value:item.blockId).join("|")}`);
  return {candidateId,sourceId:source.sourceId,role,confidence,method,reasons,evidence:ev,reviewStatus:"UNREVIEWED"};
}
function detect(label: string, explicit: boolean): {type:"PART"|"PROLOGUE"|"CHAPTER"|"EPILOGUE"|"APPENDIX"|"SECTION"|"UNKNOWN_DIVISION";ordinal?:number;explicit:boolean}|undefined {
  const s=label.trim(); if(!s) return;
  if(/^#{1,6}\s/.test(label)) return;
  if(/^(pr[oó]logo|prologue)\b/i.test(s)) return {type:"PROLOGUE",explicit};
  if(/^(ep[ií]logo|epilogue)\b/i.test(s)) return {type:"EPILOGUE",explicit};
  if(/^(ap[eé]ndice|appendix|anexo)\b/i.test(s)) return {type:"APPENDIX",explicit};
  const part=s.match(/^(?:parte|part)\s+(?:([0-9]{1,3})|([ivxlcdm]+)|(?:primera|segunda|tercera|first|second|third))\b/i);
  if(part) { const ordinal=number(part[1]??part[2]??part[0]?.split(/\s+/)[1]??""); return {type:"PART",...(ordinal!==undefined?{ordinal}:{}),explicit}; }
  const chapter=s.match(/^(?:cap[ií]tulo|chapter)\s+(?:([0-9]{1,4})|([ivxlcdm]+)|(?:uno|dos|tres|one|two|three))\b/i);
  if(chapter) { const ordinal=number(chapter[1]??chapter[2]??chapter[0]?.split(/\s+/)[1]??""); return {type:"CHAPTER",...(ordinal!==undefined?{ordinal}:{}),explicit}; }
  if(explicit) return {type:"SECTION",explicit};
}
function number(value:string):number|undefined { if(/^\d+$/.test(value)) return Number(value); const words:Record<string,number>={uno:1,dos:2,tres:3,one:1,two:2,three:3,primera:1,segunda:2,tercera:3,first:1,second:2,third:3}; if(words[value.toLowerCase()]) return words[value.toLowerCase()]; if(/^[ivxlcdm]+$/i.test(value)){const map:Record<string,number>={i:1,v:5,x:10,l:50,c:100,d:500,m:1000};let total=0,prev=0;for(const c of value.toLowerCase().split("").reverse()){const n=map[c]!;total+=n<prev?-n:n;prev=Math.max(prev,n);}return total||undefined;} }

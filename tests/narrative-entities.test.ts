import { describe, expect, it } from "vitest";
import { NormalizeSource } from "../packages/core/src/application/normalize-source.js";
import { DeterministicNarrativeEntityExtractor } from "../packages/core/src/application/deterministic-narrative-entity-extractor.js";
import { NarrativeEntityExtractionSchema } from "../packages/core/src/domain/narrative-entities.js";
import type { EntityExtractionSource } from "../packages/core/src/application/deterministic-narrative-entity-extractor.js";

const sourceId="SRC_12345678123442348234123456789abc";
function input(text:string,id=sourceId,format:"TXT"|"MARKDOWN"="TXT"):EntityExtractionSource{
  const normalized=new NormalizeSource().execute({sourceId:id,format,text});
  return{sourceId:id,workCandidateId:`WORK_${id.slice(-8)}`,status:"READY",text:normalized.text,normalizedTextSha256:normalized.normalizedTextSha256,normalizationVersion:"1",blocks:normalized.structure.blocks.map(block=>({...block,locator:block.locator})),excludedBlockIds:[]};
}
function extract(...sources:EntityExtractionSource[]){return new DeterministicNarrativeEntityExtractor().execute("project-test",sources,"2026-10-08T00:00:00.000Z");}

describe("deterministic narrative entity extraction",()=>{
  it("keeps a titled proper name available for a human same-entity decision",()=>{
    const result=extract(input("Maese Orin saludó a todos. Maese Orin volvió."));
    const titled=result.candidates.find(item=>item.nameCandidate==="Maese Orin");
    expect(titled?.reviewStatus).toBe("UNREVIEWED");
    expect(titled?.aliasCandidates).toEqual([]);
    expect(result.confirmedEntities).toEqual([]);
  });

  it("detects conservative character candidates with exact repeated mentions and UTF-16 traceability",()=>{
    const text="El doctor Mateo abrió la puerta.\n\n—No deberías estar aquí —dijo Mateo.\n\nLucía lo observó.\n\nMateo salió.";
    const result=extract(input(text));const mateo=result.candidates.find(item=>item.nameCandidate==="Mateo");const lucia=result.candidates.find(item=>item.nameCandidate==="Lucía");
    expect(mateo?.typeCandidate).toBe("CHARACTER");expect(mateo?.confidence).toBeGreaterThanOrEqual(0.8);expect(mateo?.mentionIds.length).toBe(3);expect(lucia?.typeCandidate).toBe("CHARACTER");
    for(const mention of result.mentions)expect(text.slice(mention.startOffset,mention.endOffset)).toBe(mention.surfaceText);
    expect(mateo?.reviewStatus).toBe("UNREVIEWED");expect(result.confirmedEntities).toEqual([]);
  });

  it("detects a named location and organization without promoting generic nouns",()=>{
    const result=extract(input("Regresaron a la ciudad de Valdora.\n\nValdora estaba rodeada de montañas.\n\nEl Consejo de Aram emitió la orden."));
    expect(result.candidates.find(item=>item.nameCandidate==="Valdora")?.typeCandidate).toBe("LOCATION");
    expect(result.candidates.find(item=>item.nameCandidate==="Consejo de Aram")?.typeCandidate).toBe("ORGANIZATION");
    expect(result.candidates.some(item=>["montañas","orden"].includes(item.nameCandidate.toLocaleLowerCase("es")))).toBe(false);
  });

  it("recognizes an individually named creature and conservatively named object only",()=>{
    const result=extract(input("Su perro Nox corrió hacia ella.\n\nNox gruñó.\n\nLa espada Alba fue colocada sobre la mesa.\n\nTomó a Alba antes de salir."));
    expect(result.candidates.find(item=>item.nameCandidate==="Nox")?.typeCandidate).toBe("CREATURE");
    expect(result.candidates.find(item=>item.nameCandidate==="Alba")?.typeCandidate).toBe("OBJECT");
    expect(result.candidates.some(item=>item.nameCandidate==="mesa"||item.nameCandidate==="perro")).toBe(false);
  });

  it("does not turn isolated capitalization or structural headings into people",()=>{
    const result=extract(input("# Capítulo Uno\n\nLunes fue un día difícil.\n\nHospital estaba vacío." ,sourceId,"MARKDOWN"));
    expect(result.candidates).toEqual([]);
  });

  it("filters Spanish function words, interjections, common verb forms and common nouns without requiring a large vocabulary",()=>{
    const text=["Ah, respondió el funcionario.","Nunca había estado allí.","Detrás estaba la puerta.","Ésa era otra opción.","Tengo una pregunta.","Bajó la mirada.","Vínculos importantes.","Vínculos personales.","Conocen al funcionario.","Convierte gente en árboles.","Trabajas aquí.","Acabo de encontrarlo.","Haré como que sí.","Exhaló un suspiro.","Bueno, llegó tarde.","Ven conmigo."].join("\n\n");
    const result=extract(input(text));
    expect(result.candidates).toEqual([]);
    expect(result.confirmedEntities).toEqual([]);
    expect(result.mentions).toEqual([]);
  });

  it("requires evidence beyond sentence-initial capitalization and preserves plausible proper names with local context",()=>{
    const result=extract(input("Vestía una capa roja. Vestía una capa oscura.\n\nEntonces llegó Alba. Más tarde, Alba habló.",sourceId));
    expect(result.candidates.some(item=>item.nameCandidate==="Vestía")).toBe(false);
    expect(result.candidates.find(item=>item.nameCandidate==="Alba")?.typeCandidate).toBe("CHARACTER");
    expect(result.confirmedEntities).toEqual([]);
  });

  it("requires proper-name case distribution instead of raw frequency for single tokens",()=>{
    const result=extract(input("la leche estaba tibia. luego tomó leche. la leche se derramó. Leche era el único nombre escrito con mayúscula."));
    expect(result.candidates.some(item=>item.nameCandidate.toLocaleLowerCase("es")==="leche")).toBe(false);
  });

  it("keeps repeated mid-sentence proper-case names and structurally strong multi-token names",()=>{
    const result=extract(input("Conoció a Narel. Luego encontró a Narel. Después siguió a Narel.\n\nLlegó María Elena. Más tarde, acompañó a María Elena."));
    expect(result.candidates.some(item=>item.nameCandidate==="Narel")).toBe(true);
    expect(result.candidates.some(item=>item.nameCandidate==="María Elena")).toBe(true);
  });

  it("rejects adverbs, demonstratives, and quantifiers even when context resembles a verb",()=>{
    const result=extract(input("Finalmente llegó la noche. Finalmente, volvió.\n\nÉsa salió.\n\nNinguno habló. Ninguno miró alrededor."));
    expect(result.candidates).toEqual([]);
    expect(result.confirmedEntities).toEqual([]);
  });

  it("does not promote a capitalized common noun repeatedly used after an article",()=>{
    const result=extract(input("Tomó la Leche. Luego, la Leche cayó. La Leche se derramó."));
    expect(result.candidates.some(item=>item.nameCandidate.toLocaleLowerCase("es")==="leche")).toBe(false);
  });

  it("keeps same-name candidates from different sources separate and emits a collision ambiguity",()=>{
    const second="SRC_aaaaaaaaaaaa4aaa8aaa123456789abc";const result=extract(input("Alex llegó.\n\nAlex habló.",sourceId),input("Alex entró.\n\nAlex miró alrededor.",second));
    const alex=result.candidates.filter(item=>item.nameCandidate==="Alex");expect(alex).toHaveLength(2);expect(alex[0]?.candidateId).not.toBe(alex[1]?.candidateId);expect(result.ambiguities.some(item=>["POSSIBLE_DUPLICATE_ENTITY","AMBIGUOUS_ENTITY_TYPE"].includes(item.code))).toBe(true);
  });

  it("aggregates exact names only within a confirmed Work while retaining every source mention",()=>{
    const first=input("Alex said hello.\n\nAlex looked ahead.");first.reviewedWorkId="WORKR_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";first.workOrder=0;
    const secondId="SRC_aaaaaaaaaaaa4aaa8aaa123456789abc";const second=input("Alex said goodbye.\n\nAlex looked around.",secondId);second.reviewedWorkId=first.reviewedWorkId;second.workOrder=1;
    const result=extract(first,second);const alex=result.candidates.filter(item=>item.nameCandidate==="Alex");
    expect(alex).toHaveLength(1);expect(alex[0]?.sourceIds).toEqual([sourceId,secondId]);expect(alex[0]?.mentionIds).toHaveLength(4);expect(result.mentions).toHaveLength(4);expect(new Set(result.mentions.map(item=>item.sourceId))).toEqual(new Set([sourceId,secondId]));expect(alex[0]?.reviewStatus).toBe("UNREVIEWED");expect(result.confirmedEntities).toEqual([]);expect(result.ambiguities.some(item=>item.candidateIds.includes(alex[0]!.candidateId)&&item.code!=="POSSIBLE_ALIAS")).toBe(false);expect(NarrativeEntityExtractionSchema.parse(result)).toEqual(result);
  });

  it("keeps a same-name cross-source candidate consolidated when type heuristics differ",()=>{
    const first=input("Alex llegó.\n\nAlex habló.",sourceId);first.reviewedWorkId="WORKR_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";first.workOrder=0;
    const secondId="SRC_aaaaaaaaaaaa4aaa8aaa123456789abc";const second=input("Entonces, Alex estaba aquí.",secondId);second.reviewedWorkId=first.reviewedWorkId;second.workOrder=1;
    const result=extract(first,second);const alex=result.candidates.filter(item=>item.nameCandidate==="Alex");
    expect(alex).toHaveLength(1);expect(alex[0]?.sourceIds).toEqual([sourceId,secondId]);expect(alex[0]?.mentionIds).toHaveLength(3);
    expect(result.ambiguities.some(item=>item.code==="AMBIGUOUS_ENTITY_TYPE"&&item.candidateIds.includes(alex[0]!.candidateId))).toBe(true);
    expect(result.confirmedEntities).toEqual([]);
  });

  it("produces stable candidate and mention IDs and validates its persisted shape",()=>{
    const text="—Hola —dijo Galiel.\n\nGaliel miró a Estella.\n\nEstella se fue.";const first=extract(input(text));const second=extract(input(text));
    expect(first.candidates.map(item=>item.candidateId)).toEqual(second.candidates.map(item=>item.candidateId));expect(first.mentions.map(item=>item.mentionId)).toEqual(second.mentions.map(item=>item.mentionId));
    expect(NarrativeEntityExtractionSchema.parse(first)).toEqual(first);
  });

  it("preserves diacritics as distinct names and does not extract facts or create asset records",()=>{
    const result=extract(input("José, de 42 años, vivía en Valdora.\n\nJose dijo que volvería.\n\nValdora esperaba."));
    expect(result.candidates.some(item=>item.nameCandidate==="José")).toBe(true);expect(result.candidates.some(item=>item.nameCandidate==="Jose")).toBe(true);
    expect(result).not.toHaveProperty("facts");expect(result).not.toHaveProperty("assets");
  });

  it("keeps astral emoji, accents, ñ, and dash dialogue offsets exact",()=>{
    const text="🙂 —dijo Galiel.\n\nGALIEL entró.\n\nJosé salió.\n\nJose dijo.";const result=extract(input(text));
    expect(result.candidates.filter(item=>item.nameCandidate.toLocaleLowerCase("es")==="galiel")).toHaveLength(1);
    expect(result.candidates.some(item=>item.nameCandidate==="José")).toBe(true);expect(result.candidates.some(item=>item.nameCandidate==="Jose")).toBe(true);
    for(const mention of result.mentions)expect(text.slice(mention.startOffset,mention.endOffset)).toBe(mention.surfaceText);
  });
});

import type { NarrativeProviderResponseMetadata, NarrativeReasoningContext, NarrativeReasoningProvider } from "../application/narrative-fact-ai.js";
import { GEMINI_NARRATIVE_FACT_TRANSPORT_SCHEMA, NARRATIVE_FACT_SYSTEM_INSTRUCTION, parseProviderNarrativeResponse } from "./narrative-provider-contract.js";
import { captureProviderHttpFailure, captureProviderTransportFailure, safeProviderRequestId, safeProviderSuccessMetadata } from "./narrative-provider-http-diagnostics.js";
import { NarrativeProviderCallError } from "./narrative-provider-errors.js";

export const GEMINI_NARRATIVE_AI_OUTPUT_TOKEN_BUDGET=4096;
export const GEMINI_NARRATIVE_AI_TIMEOUT_MS=60_000;
export const GEMINI_NARRATIVE_AI_THINKING_LEVEL="low" as const;
export const GEMINI_NARRATIVE_AI_RESPONSE_MIME_TYPE="application/json" as const;
const GEMINI_API_BASE="https://generativelanguage.googleapis.com/v1beta/models/";

/** Produces an inspectable wire-shape without prompts, source text, or headers. */
export function createGeminiSafeRequestSnapshot(endpoint:string,body:Record<string,unknown>){
  const generationConfig=body.generationConfig;
  const parsedEndpoint=new URL(endpoint);
  const path=parsedEndpoint.pathname;
  return {endpoint:`${parsedEndpoint.origin}${path}`,model:path.split("/models/")[1]?.split(":")[0]??"[UNKNOWN]",systemInstruction:"[REDACTED]",contents:"[REDACTED]",generationConfig};
}

export type GeminiNarrativeReasoningProviderConfig={model:string;apiKey:string;timeoutMs?:number;outputTokenBudget?:number};

export class GeminiNarrativeReasoningProvider implements NarrativeReasoningProvider{
  readonly providerId="GEMINI";
  readonly model:string;
  private readonly apiKey:string;
  private readonly timeoutMs:number;
  private readonly outputTokenBudget:number;
  private lastUsage:{inputTokens?:number;outputTokens?:number;totalTokens?:number}|undefined;
  private lastMetadata:NarrativeProviderResponseMetadata|undefined;

  constructor(config:GeminiNarrativeReasoningProviderConfig){this.model=config.model.trim();this.apiKey=config.apiKey;this.timeoutMs=config.timeoutMs??GEMINI_NARRATIVE_AI_TIMEOUT_MS;this.outputTokenBudget=config.outputTokenBudget??GEMINI_NARRATIVE_AI_OUTPUT_TOKEN_BUDGET;if(!/^[A-Za-z0-9._-]{1,160}$/u.test(this.model)||!this.apiKey||this.timeoutMs<1000||this.timeoutMs>180_000||!Number.isInteger(this.outputTokenBudget)||this.outputTokenBudget<512||this.outputTokenBudget>8192)throw new Error("Gemini narrative reasoning provider configuration is invalid");}

  async proposeFacts(context:NarrativeReasoningContext):Promise<unknown>{
    this.lastUsage=undefined;this.lastMetadata=undefined;
    const controller=new AbortController();const timeout=setTimeout(()=>controller.abort(),this.timeoutMs);
    try{
      const endpoint=`${GEMINI_API_BASE}${encodeURIComponent(this.model)}:generateContent`;
      const response=await fetch(endpoint,{method:"POST",signal:controller.signal,headers:{"content-type":"application/json","x-goog-api-key":this.apiKey},body:JSON.stringify(buildGeminiGenerateContentBody(context,this.model,this.outputTokenBudget))});
      this.lastMetadata=safeProviderSuccessMetadata(this.providerId,this.model,response.status,response.statusText,safeProviderRequestId(response.headers));
      if(!response.ok){this.lastMetadata=await captureProviderHttpFailure(response,this.providerId,this.model,this.apiKey,context);throw new NarrativeProviderCallError(response.status>=500||response.status===429?"TRANSIENT":"PROVIDER_REJECTED",this.lastMetadata.errorMessage??`Gemini rejected the request (HTTP ${response.status})`);}
      const payload=await response.json() as GeminiGenerateContentResponse;
      const candidate=payload.candidates?.[0];const content=candidate?.content?.parts?.map(part=>part.text).filter((part):part is string=>typeof part==="string").join("");
      const usage=readUsage(payload.usageMetadata);if(usage.inputTokens!==undefined||usage.outputTokens!==undefined||usage.totalTokens!==undefined)this.lastUsage={...(usage.inputTokens!==undefined?{inputTokens:usage.inputTokens}:{}),...(usage.outputTokens!==undefined?{outputTokens:usage.outputTokens}:{}),...(usage.totalTokens!==undefined?{totalTokens:usage.totalTokens}:{})};
      const finishReason=typeof candidate?.finishReason==="string"?candidate.finishReason:undefined;
      const refusalPresent=Boolean(payload.promptFeedback?.blockReason)||finishReason==="SAFETY"||finishReason==="RECITATION";
      const contentShape=content===undefined?"missing":typeof content as Exclude<NarrativeProviderResponseMetadata["contentShape"],undefined>;
      this.lastMetadata={...this.lastMetadata,...(finishReason?{finishReason}:{}),contentShape,refusalPresent,...(usage.reasoningTokens!==undefined?{reasoningTokens:usage.reasoningTokens}:{})};
      if(typeof content!=="string"||!content.length)throw new NarrativeProviderCallError("INVALID_RESPONSE","Gemini returned no structured content");
      let parsed:unknown;try{parsed=JSON.parse(content);}catch{this.lastMetadata={...this.lastMetadata,contentJsonValid:false};throw new NarrativeProviderCallError("INVALID_RESPONSE","Gemini returned invalid JSON structured content");}
      const topLevelKeys=typeof parsed==="object"&&parsed!==null&&!Array.isArray(parsed)?Object.keys(parsed).slice(0,20):undefined;
      this.lastMetadata={...this.lastMetadata,contentJsonValid:true,...(topLevelKeys?{contentTopLevelKeys:topLevelKeys}:{})};
      try{return parseProviderNarrativeResponse(parsed,(stage,valid,error)=>{this.lastMetadata={...this.lastMetadata,...(stage==="provider"?{providerSchemaValid:valid}:{authoritativeSchemaValid:valid}),...(error?{validationError:error.slice(0,500)}:{})};});}catch(error){throw new NarrativeProviderCallError("INVALID_RESPONSE",error instanceof Error?error.message:"Gemini output did not match the provider contract");}
    }catch(error){if(error instanceof NarrativeProviderCallError)throw error;if(error instanceof Error&&error.name==="AbortError"){this.lastMetadata=captureProviderTransportFailure(this.providerId,this.model,"TIMEOUT",this.apiKey);throw new NarrativeProviderCallError("TIMEOUT","Gemini request timed out");}this.lastMetadata=captureProviderTransportFailure(this.providerId,this.model,"NETWORK",this.apiKey);throw new NarrativeProviderCallError("NETWORK","Gemini request failed");}finally{clearTimeout(timeout);}
  }
  getLastUsage(){return this.lastUsage;}
  getLastResponseMetadata(){return this.lastMetadata;}
}

type GeminiGenerateContentResponse={candidates?:{finishReason?:unknown;content?:{parts?:{text?:unknown}[]}}[];promptFeedback?:{blockReason?:unknown};usageMetadata?:{promptTokenCount?:unknown;candidatesTokenCount?:unknown;totalTokenCount?:unknown;thoughtsTokenCount?:unknown}};
function readUsage(metadata:GeminiGenerateContentResponse["usageMetadata"]){const read=(value:unknown)=>typeof value==="number"&&Number.isSafeInteger(value)&&value>=0?value:undefined;const inputTokens=read(metadata?.promptTokenCount),outputTokens=read(metadata?.candidatesTokenCount),totalTokens=read(metadata?.totalTokenCount),reasoningTokens=read(metadata?.thoughtsTokenCount);return{inputTokens,outputTokens,totalTokens,reasoningTokens};}

/** Builds the REST body using only the Gemini transport schema projection. */
export function buildGeminiGenerateContentBody(context:NarrativeReasoningContext,model:string,outputTokenBudget:number,schema:unknown=GEMINI_NARRATIVE_FACT_TRANSPORT_SCHEMA){
  return {systemInstruction:{parts:[{text:NARRATIVE_FACT_SYSTEM_INSTRUCTION}]},contents:[{role:"user",parts:[{text:JSON.stringify(context)}]}],generationConfig:{responseMimeType:GEMINI_NARRATIVE_AI_RESPONSE_MIME_TYPE,responseJsonSchema:schema,thinkingConfig:{thinkingLevel:model.startsWith("gemini-3")?GEMINI_NARRATIVE_AI_THINKING_LEVEL:undefined},maxOutputTokens:outputTokenBudget}};
}

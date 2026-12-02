import type { NarrativeProviderResponseMetadata, NarrativeReasoningContext, NarrativeReasoningProvider } from "../application/narrative-fact-ai.js";
import { NARRATIVE_FACT_PROVIDER_JSON_SCHEMA, NARRATIVE_FACT_SYSTEM_INSTRUCTION, parseProviderNarrativeResponse } from "./narrative-provider-contract.js";
import { captureProviderHttpFailure, captureProviderTransportFailure, safeProviderRequestId, safeProviderSuccessMetadata } from "./narrative-provider-http-diagnostics.js";
import { NarrativeProviderCallError } from "./narrative-provider-errors.js";

export const NARRATIVE_AI_OUTPUT_TOKEN_BUDGET=4096;
export const NARRATIVE_AI_REASONING_EFFORT="low" as const;
export type OpenAiCompatibleProviderConfig={baseUrl:string;model:string;apiKey:string;timeoutMs?:number;outputTokenBudget?:number;reasoningEffort?:"low"|"medium"|"high"};
export class OpenAiCompatibleNarrativeReasoningProvider implements NarrativeReasoningProvider{
  readonly providerId="OPENAI_COMPATIBLE";
  readonly model:string;
  private readonly endpoint:URL;
  private readonly apiKey:string;
  private readonly timeoutMs:number;
  private readonly outputTokenBudget:number;
  private readonly reasoningEffort:"low"|"medium"|"high";
  private lastUsage:{inputTokens?:number;outputTokens?:number;totalTokens?:number}|undefined;
  private lastMetadata:NarrativeProviderResponseMetadata|undefined;
  constructor(config:OpenAiCompatibleProviderConfig){this.endpoint=chatCompletionsEndpoint(config.baseUrl);this.model=config.model.trim();this.apiKey=config.apiKey;this.timeoutMs=config.timeoutMs??60_000;this.outputTokenBudget=config.outputTokenBudget??NARRATIVE_AI_OUTPUT_TOKEN_BUDGET;this.reasoningEffort=config.reasoningEffort??NARRATIVE_AI_REASONING_EFFORT;if(!this.model||!this.apiKey||this.timeoutMs<1000||this.timeoutMs>180_000||!Number.isInteger(this.outputTokenBudget)||this.outputTokenBudget<512||this.outputTokenBudget>8192)throw new Error("Narrative reasoning provider configuration is invalid");}
  async proposeFacts(context:NarrativeReasoningContext):Promise<unknown>{
    this.lastUsage=undefined;this.lastMetadata=undefined;
    const controller=new AbortController();const timeout=setTimeout(()=>controller.abort(),this.timeoutMs);
    try{
      const response=await fetch(this.endpoint,{method:"POST",signal:controller.signal,headers:{"content-type":"application/json",authorization:`Bearer ${this.apiKey}`},body:JSON.stringify({model:this.model,temperature:0,reasoning_effort:this.reasoningEffort,max_tokens:this.outputTokenBudget,response_format:{type:"json_schema",json_schema:{name:"vertoria_narrative_fact_proposals",strict:true,schema:NARRATIVE_FACT_PROVIDER_JSON_SCHEMA}},messages:[{role:"system",content:systemInstruction},{role:"user",content:JSON.stringify(context)}]})});
      this.lastMetadata=safeProviderSuccessMetadata(this.providerId,this.model,response.status,response.statusText,safeProviderRequestId(response.headers));
      if(!response.ok){this.lastMetadata=await captureProviderHttpFailure(response,this.providerId,this.model,this.apiKey,context);throw new NarrativeProviderCallError(response.status>=500||response.status===429?"TRANSIENT":"PROVIDER_REJECTED",this.lastMetadata.errorMessage??`Provider rejected request (HTTP ${response.status})`);}
      const payload=await response.json() as {choices?:{finish_reason?:unknown;message?:{content?:unknown;refusal?:unknown}}[];usage?:{prompt_tokens?:unknown;completion_tokens?:unknown;total_tokens?:unknown;input_tokens?:unknown;output_tokens?:unknown;completion_tokens_details?:{reasoning_tokens?:unknown}}};
      const choice=payload.choices?.[0],message=choice?.message,content=message?.content;
      const read=(...values:unknown[])=>{const value=values.find(item=>typeof item==="number"&&Number.isSafeInteger(item)&&item>=0);return typeof value==="number"?value:undefined;};
      const inputTokens=read(payload.usage?.prompt_tokens,payload.usage?.input_tokens),outputTokens=read(payload.usage?.completion_tokens,payload.usage?.output_tokens),totalTokens=read(payload.usage?.total_tokens),reasoningTokens=read(payload.usage?.completion_tokens_details?.reasoning_tokens);
      if(inputTokens!==undefined||outputTokens!==undefined||totalTokens!==undefined)this.lastUsage={...(inputTokens!==undefined?{inputTokens}:{}),...(outputTokens!==undefined?{outputTokens}:{}),...(totalTokens!==undefined?{totalTokens}:{})};
      const contentShape=content===undefined?"missing":content===null?"null":Array.isArray(content)?"array":typeof content as NarrativeProviderResponseMetadata["contentShape"];
      this.lastMetadata={...this.lastMetadata,...(typeof choice?.finish_reason==="string"?{finishReason:choice.finish_reason}:{}),...(contentShape?{contentShape}:{}),refusalPresent:typeof message?.refusal==="string"&&message.refusal.length>0,...(reasoningTokens!==undefined?{reasoningTokens}:{})};
      if(typeof content!=="string")throw new NarrativeProviderCallError("INVALID_RESPONSE","Narrative provider returned no structured content");
      let parsed:unknown;try{parsed=JSON.parse(content);}catch{this.lastMetadata={...this.lastMetadata,contentJsonValid:false};throw new NarrativeProviderCallError("INVALID_RESPONSE","Narrative provider returned invalid structured content");}
      const topLevelKeys=typeof parsed==="object"&&parsed!==null&&!Array.isArray(parsed)?Object.keys(parsed).slice(0,20):undefined;
      this.lastMetadata={...this.lastMetadata,contentJsonValid:true,...(topLevelKeys?{contentTopLevelKeys:topLevelKeys}:{})};
      try{return parseProviderNarrativeResponse(parsed,(stage,valid,error)=>{this.lastMetadata={...this.lastMetadata,...(stage==="provider"?{providerSchemaValid:valid}:{authoritativeSchemaValid:valid}),...(error?{validationError:error.slice(0,500)}:{})};});}catch(error){throw new NarrativeProviderCallError("INVALID_RESPONSE",error instanceof Error?error.message:"Provider output was invalid");}
    }catch(error){if(error instanceof NarrativeProviderCallError)throw error;if(error instanceof Error&&error.name==="AbortError"){this.lastMetadata=captureProviderTransportFailure(this.providerId,this.model,"TIMEOUT",this.apiKey);throw new NarrativeProviderCallError("TIMEOUT","Narrative provider request timed out");}this.lastMetadata=captureProviderTransportFailure(this.providerId,this.model,"NETWORK",this.apiKey);throw new NarrativeProviderCallError("NETWORK","Narrative provider request failed");}finally{clearTimeout(timeout);}
  }
  getLastUsage(){return this.lastUsage;}
  getLastResponseMetadata(){return this.lastMetadata;}
}
export { NARRATIVE_FACT_PROVIDER_JSON_SCHEMA } from "./narrative-provider-contract.js";
export { NarrativeProviderCallError } from "./narrative-provider-errors.js";
function chatCompletionsEndpoint(baseUrl:string){let parsed:URL;try{parsed=new URL(baseUrl);}catch{throw new Error("Narrative reasoning provider endpoint is invalid");}if(!["https:","http:"].includes(parsed.protocol)||parsed.username||parsed.password||parsed.search||parsed.hash)throw new Error("Narrative reasoning provider endpoint is invalid");const loopback=["localhost","127.0.0.1","::1","[::1]"].includes(parsed.hostname);if(parsed.protocol!=="https:"&&!loopback)throw new Error("Non-local narrative providers require HTTPS");const trimmed=parsed.pathname.replace(/\/$/u,"");parsed.pathname=`${trimmed}/chat/completions`.replace(/\/+/gu,"/");return parsed;}
const systemInstruction=NARRATIVE_FACT_SYSTEM_INSTRUCTION;

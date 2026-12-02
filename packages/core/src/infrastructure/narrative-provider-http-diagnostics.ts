import type { NarrativeProviderResponseMetadata, NarrativeReasoningContext } from "../application/narrative-fact-ai.js";

const BODY_LIMIT=12_000;
const STORED_BODY_LIMIT=1_200;
const REQUEST_ID_HEADERS=["x-request-id","request-id","x-goog-request-id","x-goog-trace-id","traceparent"] as const;

export async function captureProviderHttpFailure(response:Response,provider:string,model:string,apiKey:string,context:NarrativeReasoningContext):Promise<NarrativeProviderResponseMetadata>{
  const raw=await readBoundedBody(response);
  const sanitized=sanitizeBody(raw,apiKey,context);
  const requestId=firstHeader(response.headers,REQUEST_ID_HEADERS);
  const parsed=parseSafeProviderError(sanitized);
  return{provider,model,httpStatus:response.status,statusText:cleanText(response.statusText,100),...(requestId?{requestId}:{}),timestamp:new Date().toISOString(),errorKind:"HTTP",...(parsed.code?{errorCode:parsed.code}:{}),...(parsed.status?{providerErrorStatus:parsed.status}:{}),...(parsed.message?{errorMessage:parsed.message}:{}),...(sanitized?{errorBody:sanitized.slice(0,STORED_BODY_LIMIT)}:{})};
}

export function captureProviderTransportFailure(provider:string,model:string,errorKind:"TIMEOUT"|"NETWORK",apiKey:string):NarrativeProviderResponseMetadata{
  void apiKey;
  return{provider,model,timestamp:new Date().toISOString(),errorKind,errorMessage:errorKind==="TIMEOUT"?"Provider request timed out":"Provider request failed before an HTTP response was received"};
}

export function safeProviderSuccessMetadata(provider:string,model:string,httpStatus:number,statusText:string,requestId:string|undefined):NarrativeProviderResponseMetadata{
  return{provider,model,httpStatus,statusText:cleanText(statusText,100),...(requestId?{requestId}:{}),timestamp:new Date().toISOString()};
}

export function safeProviderRequestId(headers:Headers){return firstHeader(headers,REQUEST_ID_HEADERS);}

async function readBoundedBody(response:Response){if(!response.body)return"";const reader=response.body.getReader();const chunks:Uint8Array[]=[];let length=0;try{while(length<=BODY_LIMIT){const item=await reader.read();if(item.done)break;chunks.push(item.value);length+=item.value.byteLength;}if(length>BODY_LIMIT)await reader.cancel();}catch{try{await reader.cancel();}catch{}}const bytes=new Uint8Array(Math.min(length,BODY_LIMIT));let offset=0;for(const chunk of chunks){const count=Math.min(chunk.byteLength,BODY_LIMIT-offset);if(count<=0)break;bytes.set(chunk.subarray(0,count),offset);offset+=count;}return new TextDecoder().decode(bytes);}
function firstHeader(headers:Headers,names:readonly string[]){for(const name of names){const value=headers.get(name);if(value){const clean=cleanText(value,160);if(clean)return clean;}}return undefined;}
function parseSafeProviderError(raw:string){if(!raw)return{};try{const value=JSON.parse(raw) as unknown;if(!value||typeof value!=="object")return{message:raw};const root=value as Record<string,unknown>;const nested=root.error&&typeof root.error==="object"?root.error as Record<string,unknown>:root;return{...(typeof nested.code==="string"||typeof nested.code==="number"?{code:cleanText(String(nested.code),80)}:{}),...(typeof nested.status==="string"?{status:cleanText(nested.status,80)}:{}),...(typeof nested.message==="string"?{message:cleanText(nested.message,STORED_BODY_LIMIT)}:{})};}catch{return{message:raw};}}
function sanitizeBody(raw:string,apiKey:string,context:NarrativeReasoningContext){let value=raw;if(apiKey)value=value.split(apiKey).join("[REDACTED]");value=value.replace(/Bearer\s+[^\s"'<>]+/giu,"Bearer [REDACTED]").replace(/AIza[0-9A-Za-z_-]{20,}/gu,"[REDACTED]").replace(/(?:api[_-]?key|authorization)(\s*[=:]\s*)[^\s,"'}]+/giu,"$1[REDACTED]");const narrative=[JSON.stringify(context),...context.blocks.map(block=>block.text),context.source.displayName,...context.entities.flatMap(entity=>[entity.canonicalName,...entity.surfaceForms])].filter(item=>item.length>=24).sort((a,b)=>b.length-a.length);for(const item of narrative)value=value.split(item).join("[NARRATIVE REDACTED]");const narrativeWords=[...new Set([...context.blocks.flatMap(block=>block.text.split(/[^\p{L}\p{N}_-]+/u)),context.source.displayName,...context.entities.flatMap(entity=>[entity.canonicalName,...entity.surfaceForms])].filter(word=>word.length>=4||/\d{2,}/u.test(word)))].sort((a,b)=>b.length-a.length);for(const word of narrativeWords)value=value.replace(new RegExp(`(?<![\\p{L}\\p{N}_])${escapeRegExp(word)}(?![\\p{L}\\p{N}_])`,"giu"),"[NARRATIVE REDACTED]");value=cleanText(value,BODY_LIMIT);if(!value)return"";try{const json=JSON.parse(value) as unknown;if(json&&typeof json==="object"){const root=json as Record<string,unknown>;const error=root.error&&typeof root.error==="object"?root.error as Record<string,unknown>:root;const safeError:Record<string,unknown>={};for(const key of ["code","status","message"]){const item=error[key];if(typeof item==="string"||typeof item==="number")safeError[key]=cleanText(String(item),key==="message"?500:80);}return Object.keys(safeError).length?JSON.stringify({error:safeError}):JSON.stringify({message:"Provider returned a JSON error response"});}}catch{}return value.slice(0,STORED_BODY_LIMIT);}
function escapeRegExp(value:string){return value.replace(/[.*+?^${}()|[\]\\]/gu,"\\$&");}
function cleanText(value:string,limit:number){return value.replace(/[\u0000-\u001f\u007f]/gu," ").replace(/\s+/gu," ").trim().slice(0,limit);}

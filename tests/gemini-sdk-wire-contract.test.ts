import { afterEach, describe, expect, it, vi } from "vitest";
import { GoogleGenAI, ThinkingLevel } from "@google/genai";
import { readNarrativeReasoningProvider } from "../apps/server/src/server.js";
import type { NarrativeReasoningContext, NarrativeReasoningProvider } from "../packages/core/src/application/narrative-fact-ai.js";
import { buildGeminiGenerateContentBody, GeminiNarrativeReasoningProvider, GEMINI_NARRATIVE_AI_OUTPUT_TOKEN_BUDGET, GEMINI_NARRATIVE_AI_RESPONSE_MIME_TYPE, GEMINI_NARRATIVE_AI_THINKING_LEVEL } from "../packages/core/src/infrastructure/gemini-narrative-reasoning-provider.js";
import { GEMINI_NARRATIVE_FACT_TRANSPORT_SCHEMA, NARRATIVE_FACT_PROVIDER_JSON_SCHEMA, NARRATIVE_FACT_SYSTEM_INSTRUCTION, parseProviderNarrativeResponse, projectGeminiTransportSchema } from "../packages/core/src/infrastructure/narrative-provider-contract.js";
import { NarrativeReasoningResponseSchema } from "../packages/core/src/domain/narrative-fact-ai.js";

const model = "gemini-3.8-flash";
const dummyKey = "TEST_KEY_NOT_REAL";
const sourceSentinel = "SOURCE_PROSE_SENTINEL";
const minimalSchema = {
  type: "object",
  properties: { proposals: { type: "array", items: { type: "object" } } },
  required: ["proposals"],
};
const syntheticSchema = {
  type: "object",
  properties: { proposals: { type: "array", items: { type: "object", properties: { predicate: { type: "string" } }, required: ["predicate"], additionalProperties: false } } },
  required: ["proposals"], additionalProperties: false,
};

type CapturedRequest = {
  url: string;
  method: string;
  headers: Record<string, string>;
  body: Record<string, unknown>;
};

const context: NarrativeReasoningContext = {
  contextId: "NFCX_TEST",
  projectId: "PROJECT_TEST",
  workIds: ["WORK_TEST"],
  source: { sourceId: "SRC_TEST", displayName: "[REDACTED_TEXT]", activeCanon: true },
  blocks: [{ sourceId: "SRC_TEST", blockId: "NB_TEST", startOffset: 0, endOffset: sourceSentinel.length, text: sourceSentinel }],
  entities: [],
  effectiveMentions: [],
  supportedPredicates: ["AGE"],
};

afterEach(() => vi.unstubAllGlobals());

describe("Gemini wire contract: official SDK versus Vertoria REST adapter", () => {
  it("captures the minimal official SDK request through a transport that cannot reach the network", async () => {
    const blockedGlobalFetch = vi.fn(async () => { throw new Error("Unexpected global network access"); });
    vi.stubGlobal("fetch", blockedGlobalFetch);
    const { request, transport } = await captureSdkRequest(minimalSchema);

    expect(transport).toHaveBeenCalledTimes(1);
    expect(blockedGlobalFetch).not.toHaveBeenCalled();
    expect(request.method).toBe("POST");
    expect(request.url).toBe(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`);
    expect(request.headers["x-goog-api-key"]).toBe("[REDACTED]");
    expect(request.body.generationConfig).toMatchObject({
      responseMimeType: "application/json",
      responseJsonSchema: minimalSchema,
      thinkingConfig: { thinkingLevel: "LOW" },
      maxOutputTokens: 4096,
    });
    expect(request.body.generationConfig).not.toHaveProperty("responseSchema");
    expect(request.body.generationConfig).not.toHaveProperty("responseFormat");
    const safe = safeRequest(request);
    expect(JSON.stringify(safe)).not.toContain(dummyKey);
    expect(JSON.stringify(safe)).not.toContain(sourceSentinel);
  });

  it("captures SDK enum casing and matches the live-accepted Vertoria REST request after REST normalization", async () => {
    const blockedGlobalFetch = vi.fn(async () => { throw new Error("Unexpected global network access"); });
    vi.stubGlobal("fetch", blockedGlobalFetch);
    const sdk = await captureSdkRequest(GEMINI_NARRATIVE_FACT_TRANSPORT_SCHEMA);
    const manual = await captureManualRequest();
    const sdkSafe = safeRequest(sdk.request);
    const manualSafe = safeRequest(manual.request);

    expect(sdk.transport).toHaveBeenCalledTimes(1);
    expect(manual.transport).toHaveBeenCalledTimes(1);
    expect(blockedGlobalFetch).not.toHaveBeenCalled();
    expect(sdk.request.method).toBe("POST");
    expect(manual.request.method).toBe("POST");
    expect(sdk.request.url).toBe(manual.request.url);
    const sdkBodyForRestComparison = structuredClone(sdk.request.body);
    (sdkBodyForRestComparison.generationConfig as Record<string, unknown>).thinkingConfig = { thinkingLevel: GEMINI_NARRATIVE_AI_THINKING_LEVEL };
    expect(normalize(sdkBodyForRestComparison)).toEqual(normalize(manual.request.body));
    expect(sdk.request.body.contents).toEqual([{ role: "user", parts: [{ text: JSON.stringify(context) }] }]);
    expect(sdk.request.body.systemInstruction).toEqual({ parts: [{ text: NARRATIVE_FACT_SYSTEM_INSTRUCTION }] });

    const sdkConfig = sdk.request.body.generationConfig as Record<string, unknown>;
    const manualConfig = manual.request.body.generationConfig as Record<string, unknown>;
    expect(sdkConfig.responseMimeType).toBe("application/json");
    expect(sdkConfig.responseJsonSchema).toEqual(GEMINI_NARRATIVE_FACT_TRANSPORT_SCHEMA);
    expect(sdkConfig).not.toHaveProperty("responseSchema");
    expect(sdkConfig).not.toHaveProperty("responseFormat");
    expect(sdkConfig.thinkingConfig).toEqual({ thinkingLevel: "LOW" });
    expect(ThinkingLevel.LOW).toBe("LOW");
    expect(sdkConfig.maxOutputTokens).toBe(4096);
    expect(manualConfig.thinkingConfig).toEqual({ thinkingLevel: "low" });
    expect(GEMINI_NARRATIVE_AI_THINKING_LEVEL).toBe("low");

    const sdkOnlyHeaders = Object.keys(sdk.request.headers).filter(name => !(name in manual.request.headers)).sort();
    expect(sdkOnlyHeaders).toEqual(["user-agent", "x-goog-api-client"]);
    expect(sdk.request.headers["x-goog-api-client"]).toContain("google-genai-sdk/2.30.0");
    expect(sdk.request.headers["user-agent"]).toContain("google-genai-sdk/2.30.0");
    expect(blockedGlobalFetch).not.toHaveBeenCalled();

    expect(JSON.stringify(sdkSafe)).not.toContain(dummyKey);
    expect(JSON.stringify(sdkSafe)).not.toContain(sourceSentinel);
    expect(JSON.stringify(manualSafe)).not.toContain(dummyKey);
    expect(JSON.stringify(manualSafe)).not.toContain(sourceSentinel);
    expect(manualSafe).toMatchSnapshot("sanitized final manual Gemini request");
  });

  it("sends the explicit versus inferred calibration as provider instructions without changing the schema", async () => {
    const { request } = await captureManualRequest();
    const systemInstruction = (request.body.systemInstruction as { parts: { text: string }[] }).parts[0]!.text;
    const generationConfig = request.body.generationConfig as Record<string, unknown>;

    expect(systemInstruction).toBe(NARRATIVE_FACT_SYSTEM_INSTRUCTION);
    expect(systemInstruction).toContain("EXPLICIT_CANON: the supplied evidence directly asserts the same fact");
    expect(systemInstruction).toContain("Faithful paraphrase, predicate/value normalization");
    expect(systemInstruction).toContain("INFERRED: use only when the fact requires at least one additional unstated premise or deduction");
    expect(systemInstruction).toContain("AMBIGUOUS: use when more than one reasonable reading remains");
    expect(systemInstruction).toContain("never emit USER_CONFIRMED");
    expect(generationConfig.responseJsonSchema).toEqual(GEMINI_NARRATIVE_FACT_TRANSPORT_SCHEMA);
    expect(NARRATIVE_FACT_PROVIDER_JSON_SCHEMA.properties.proposals.maxItems).toBe(30);
    expect(NARRATIVE_FACT_SYSTEM_INSTRUCTION).not.toContain("USER_CONFIRMED = EXPLICIT_CANON");
  });

  it("projects a compact structural schema while leaving the shared authoritative provider contract intact", async () => {
    const projected = GEMINI_NARRATIVE_FACT_TRANSPORT_SCHEMA;
    const metrics = inspectSchema(projected);
    const proposals = NARRATIVE_FACT_PROVIDER_JSON_SCHEMA.properties.proposals;
    const projectedProposals = (projected as typeof NARRATIVE_FACT_PROVIDER_JSON_SCHEMA).properties.proposals;
    const authoritativeEvidence = proposals.items.properties.evidenceClaims;
    const projectedEvidence = projectedProposals.items.properties.evidenceClaims;
    expect(projected).toEqual(projectGeminiTransportSchema(NARRATIVE_FACT_PROVIDER_JSON_SCHEMA));
    expect(proposals.maxItems).toBe(30);
    expect(projectedProposals).not.toHaveProperty("maxItems");
    expect(authoritativeEvidence).toMatchObject({ type: "array", minItems: 1, maxItems: 8 });
    expect(projectedEvidence).toEqual(authoritativeEvidence);
    expect(metrics.descriptionCount).toBe(0);
    expect(metrics.titleCount).toBe(0);
    expect(metrics.serializedBytes).toBe(JSON.stringify(projectGeminiTransportSchema(NARRATIVE_FACT_PROVIDER_JSON_SCHEMA)).length);
    expect(metrics.keywords.every(keyword => ["type","properties","required","items","enum","minimum","maximum","minItems","maxItems","additionalProperties"].includes(keyword))).toBe(true);
    expect(metrics.enumValues).not.toContain("USER_CONFIRMED");
    expect((projected as typeof NARRATIVE_FACT_PROVIDER_JSON_SCHEMA).properties.proposals.type).toBe("array");
    expect(NARRATIVE_FACT_PROVIDER_JSON_SCHEMA.properties.proposals.type).toBe("array");
    expect(JSON.stringify(projected)).not.toMatch(/"(description|title|examples|default|\$id|\$anchor|\$defs|\$ref)"/u);
    expect(JSON.stringify(NARRATIVE_FACT_SYSTEM_INSTRUCTION)).toContain("never emit USER_CONFIRMED");
  });

  it("rejects more than 30 proposals authoritatively without truncating the response", () => {
    const excessive = Array.from({ length: 31 }, (_, index) => ({
      subjectEntityId: "00000000-0000-4000-8000-000000000001",
      predicate: "AGE",
      value: { type: "TEXT", value: `synthetic-${index}` },
      classification: "EXPLICIT_CANON" as const,
      confidence: 0.5,
      evidenceClaims: [{ sourceId: "SRC_SYNTHETIC", blockId: "BLOCK_SYNTHETIC", quote: "synthetic quote" }],
    }));
    expect(excessive).toHaveLength(31);
    expect(NarrativeReasoningResponseSchema.safeParse({ proposals: excessive }).success).toBe(false);

    const providerExcessive = {
      proposals: Array.from({ length: 31 }, (_, index) => ({
        subjectEntityId: "ENTITY_SYNTHETIC",
        predicate: "AGE",
        valueType: "TEXT",
        textValue: `synthetic-${index}`,
        numberValue: null,
        booleanValue: null,
        entityId: null,
        classification: "EXPLICIT_CANON",
        confidence: 0.5,
        evidenceClaims: [{ sourceId: "SRC_SYNTHETIC", blockId: "BLOCK_SYNTHETIC", quote: "synthetic quote" }],
        shortRationale: "synthetic",
      })),
    };
    const stages: string[] = [];
    expect(() => parseProviderNarrativeResponse(providerExcessive, stage => stages.push(stage))).toThrow(/Provider output did not match/u);
    expect(providerExcessive.proposals).toHaveLength(31);
    expect(stages).toEqual(["provider"]);
  });

  it("keeps the synthetic structural control unchanged through the body and offline SDK serialization", async () => {
    const blockedGlobalFetch = vi.fn(async () => { throw new Error("Unexpected global network access"); });
    vi.stubGlobal("fetch", blockedGlobalFetch);
    const body = buildGeminiGenerateContentBody(context, model, GEMINI_NARRATIVE_AI_OUTPUT_TOKEN_BUDGET, syntheticSchema);
    expect(body.generationConfig.responseJsonSchema).toEqual(syntheticSchema);
    const sdk = await captureSdkRequest(syntheticSchema);
    expect(sdk.request.body.generationConfig).toMatchObject({ responseJsonSchema: syntheticSchema });
    expect(sdk.transport).toHaveBeenCalledTimes(1);
    expect(blockedGlobalFetch).not.toHaveBeenCalled();
  });

  it("accepts a valid empty result and keeps provider DTOs behind NarrativeReasoningProvider", async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text: "{\"proposals\":[]}" }] } }] }), { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    const provider: NarrativeReasoningProvider = new GeminiNarrativeReasoningProvider({ model, apiKey: dummyKey });
    expect(await provider.proposeFacts(context)).toEqual({ proposals: [] });
    expect(provider.providerId).toBe("GEMINI");
    expect(GEMINI_NARRATIVE_AI_RESPONSE_MIME_TYPE).toBe("application/json");
    expect(GEMINI_NARRATIVE_AI_OUTPUT_TOKEN_BUDGET).toBe(4096);
  });

  it("redacts dummy credentials and source prose from provider error diagnostics", async () => {
    const body = JSON.stringify({ error: { code: 400, status: "INVALID_ARGUMENT", message: `Rejected ${sourceSentinel} ${dummyKey}` } });
    vi.stubGlobal("fetch", vi.fn(async () => new Response(body, { status: 400, statusText: "Bad Request" })));
    const provider = new GeminiNarrativeReasoningProvider({ model, apiKey: dummyKey });
    await expect(provider.proposeFacts(context)).rejects.toThrow("Rejected");
    const metadata = provider.getLastResponseMetadata();
    expect(metadata?.httpStatus).toBe(400);
    expect(metadata?.errorMessage).not.toContain(dummyKey);
    expect(metadata?.errorMessage).not.toContain(sourceSentinel);
    expect(metadata?.errorBody).not.toContain(dummyKey);
    expect(metadata?.errorBody).not.toContain(sourceSentinel);
    expect(metadata?.errorBody?.length).toBeLessThanOrEqual(1200);
  });

  it("requires explicit process opt-in before configuring a live provider", () => {
    const env = { VERTORIA_NARRATIVE_AI_PROVIDER: "gemini", VERTORIA_NARRATIVE_AI_MODEL: model, VERTORIA_NARRATIVE_AI_API_KEY: dummyKey };
    expect(readNarrativeReasoningProvider(env)).toBeUndefined();
    expect(readNarrativeReasoningProvider({ ...env, VERTORIA_ALLOW_LIVE_AI_SMOKE: "1" })?.providerId).toBe("GEMINI");
  });
});

async function captureSdkRequest(schema: unknown): Promise<{ request: CapturedRequest; transport: ReturnType<typeof vi.fn> }> {
  let captured: CapturedRequest | undefined;
  const transport = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    captured = captureRequest(input, init);
    return emptySdkResponse();
  });
  const client = new GoogleGenAI({ apiKey: dummyKey, apiVersion: "v1beta", httpOptions: { fetch: transport } });
  await client.models.generateContent({
    model,
    contents: [{ role: "user", parts: [{ text: JSON.stringify(context) }] }],
    config: {
      systemInstruction: { parts: [{ text: NARRATIVE_FACT_SYSTEM_INSTRUCTION }] },
      responseMimeType: "application/json",
      responseJsonSchema: schema,
      thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
      maxOutputTokens: 4096,
    },
  });
  if (!captured) throw new Error("SDK transport did not capture an outgoing request");
  return { request: captured, transport };
}

function inspectSchema(schema:unknown){
  let nodes=0,maxDepth=0,propertyCount=0,descriptionCount=0,titleCount=0;
  const keywords=new Set<string>(),enumValues:string[]=[];
  function visit(value:unknown,depth:number){
    if(Array.isArray(value)){for(const item of value)visit(item,depth);return;}
    if(!value||typeof value!=="object")return;
    nodes++;maxDepth=Math.max(maxDepth,depth);
    for(const [key,child] of Object.entries(value)){
      if(["type","properties","required","items","enum","minimum","maximum","minItems","maxItems","additionalProperties"].includes(key))keywords.add(key);
      if(key==="properties"&&child&&typeof child==="object")propertyCount+=Object.keys(child).length;
      if(key==="description")descriptionCount++;
      if(key==="title")titleCount++;
      if(key==="enum"&&Array.isArray(child))enumValues.push(...child.filter((item):item is string=>typeof item==="string"));
      visit(child,depth+1);
    }
  }
  visit(schema,1);
  return {serializedBytes:JSON.stringify(schema).length,nodes,maxDepth,propertyCount,descriptionCount,titleCount,keywords:[...keywords],enumValues};
}

async function captureManualRequest(): Promise<{ request: CapturedRequest; transport: ReturnType<typeof vi.fn> }> {
  let captured: CapturedRequest | undefined;
  const transport = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    captured = captureRequest(input, init);
    return new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text: "{\"proposals\":[]}" }] } }] }), { status: 200 });
  });
  vi.stubGlobal("fetch", transport);
  await new GeminiNarrativeReasoningProvider({ model, apiKey: dummyKey }).proposeFacts(context);
  if (!captured) throw new Error("Vertoria transport did not capture an outgoing request");
  return { request: captured, transport };
}

function captureRequest(input: RequestInfo | URL, init?: RequestInit): CapturedRequest {
  const url = new URL(input instanceof Request ? input.url : String(input));
  url.searchParams.delete("key");
  const headers = new Headers(init?.headers);
  const safeHeaders = Object.fromEntries([...headers.keys()].sort().map(name => [
    name,
    name === "x-goog-api-key" || name === "authorization" ? "[REDACTED]" : headers.get(name) ?? "",
  ]));
  return {
    url: url.toString(),
    method: init?.method ?? (input instanceof Request ? input.method : "GET"),
    headers: safeHeaders,
    body: JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>,
  };
}

function safeRequest(request: CapturedRequest) {
  return {
    method: request.method,
    url: request.url,
    headers: request.headers,
    body: redactTextFields(request.body),
  };
}

function redactTextFields(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(redactTextFields);
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.entries(value).map(([key, child]) => [key, key === "text" ? "[REDACTED_TEXT]" : redactTextFields(child)]));
  }
  return value;
}

function normalize(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(normalize);
  if (value && typeof value === "object") return Object.fromEntries(Object.keys(value).sort().map(key => [key, normalize((value as Record<string, unknown>)[key])]));
  return value;
}

function emptySdkResponse() {
  return new Response(JSON.stringify({ candidates: [{ content: { role: "model", parts: [{ text: "{\"proposals\":[]}" }] } }] }), { status: 200, headers: { "content-type": "application/json" } });
}

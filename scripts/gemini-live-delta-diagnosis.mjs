import { Buffer } from "node:buffer";
import { GEMINI_NARRATIVE_FACT_TRANSPORT_SCHEMA, NARRATIVE_FACT_SYSTEM_INSTRUCTION, parseProviderNarrativeResponse } from "../dist/packages/core/src/infrastructure/narrative-provider-contract.js";

const model = "gemini-3.8-flash";
const apiKey = process.env.VERTORIA_NARRATIVE_AI_API_KEY;
const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`;
const basePrompt = "Reply with the word OK.";
const compactSchema = {
  type: "object",
  properties: { answer: { type: "string" } },
  required: ["answer"],
  additionalProperties: false,
};
const syntheticContext = {
  contextId: "NFCX_DIAGNOSTIC_0001",
  projectId: "PROJECT_SYNTHETIC",
  workIds: ["WORK_SYNTHETIC"],
  source: { sourceId: "SRC_00000000-0000-4000-8000-000000000000", displayName: "Synthetic diagnostic source", activeCanon: true },
  blocks: [{ sourceId: "SRC_00000000-0000-4000-8000-000000000000", blockId: "NB_00000000000000000000000000000000", startOffset: 0, endOffset: 0, text: "Synthetic diagnostic excerpt; no narrative or entities supplied." }],
  entities: [],
  effectiveMentions: [],
  supportedPredicates: [],
};

if (!apiKey) {
  process.stderr.write("Gemini diagnostic stopped: server-side API key unavailable.\n");
  process.exit(2);
}

const stages = [
  {
    number: 1,
    label: "MINIMAL",
    body: { contents: [{ parts: [{ text: basePrompt }] }] },
    mechanism: "NONE",
    validate: text => typeof text === "string" && text.trim().length > 0,
  },
  {
    number: 2,
    label: "THINKING_ONLY",
    body: { contents: [{ parts: [{ text: basePrompt }] }], generationConfig: { thinkingConfig: { thinkingLevel: "low" } } },
    mechanism: "NONE",
    validate: text => typeof text === "string" && text.trim().length > 0,
  },
  {
    number: 3,
    label: "MINIMAL_STRUCTURED_OUTPUT",
    body: {
      contents: [{ parts: [{ text: "Return JSON containing answer set to OK." }] }],
      generationConfig: { thinkingConfig: { thinkingLevel: "low" }, responseFormat: { text: { mimeType: "APPLICATION_JSON", schema: compactSchema } } },
    },
    schema: compactSchema,
    mechanism: "generationConfig.responseFormat.text(mimeType,schema)",
    validate: text => {
      try { const value = JSON.parse(text); return value?.answer === "OK"; } catch { return false; }
    },
  },
  {
    number: 4,
    label: "VERTORIA_TRANSPORT_SCHEMA",
    body: {
      systemInstruction: { parts: [{ text: NARRATIVE_FACT_SYSTEM_INSTRUCTION }] },
      contents: [{ parts: [{ text: JSON.stringify(syntheticContext) }] }],
      generationConfig: { thinkingConfig: { thinkingLevel: "low" }, responseFormat: { text: { mimeType: "APPLICATION_JSON", schema: GEMINI_NARRATIVE_FACT_TRANSPORT_SCHEMA } } },
    },
    schema: GEMINI_NARRATIVE_FACT_TRANSPORT_SCHEMA,
    mechanism: "generationConfig.responseFormat.text(mimeType,schema)",
    validate: text => {
      try {
        const parsed = parseProviderNarrativeResponse(JSON.parse(text));
        return Array.isArray(parsed.proposals) && parsed.proposals.length === 0;
      } catch { return false; }
    },
  },
];

for (const stage of stages) {
  const record = {
    call: stage.number,
    label: stage.label,
    model,
    topLevelBodyKeys: Object.keys(stage.body),
    generationConfigKeys: Object.keys(stage.body.generationConfig ?? {}),
    thinkingLevel: stage.body.generationConfig?.thinkingConfig?.thinkingLevel ?? "NOT_SENT",
    structuredOutputMechanism: stage.mechanism,
    schemaBytes: stage.schema ? Buffer.byteLength(JSON.stringify(stage.schema)) : 0,
    inputBytes: stage.body.contents.reduce((sum, content) => sum + content.parts.reduce((partSum, part) => partSum + Buffer.byteLength(part.text), 0), 0),
    httpStatus: "NO_RESPONSE",
    responsePresent: false,
    result: "FAIL",
    safeProviderError: "NONE",
  };

  let response;
  try {
    response = await fetch(endpoint, {
      method: "POST",
      headers: { "content-type": "application/json", "x-goog-api-key": apiKey },
      body: JSON.stringify(stage.body),
      signal: AbortSignal.timeout(45_000),
    });
  } catch (error) {
    record.safeProviderError = sanitize(error instanceof Error ? error.message : "Network request failed");
    print(record);
    process.exit(1);
  }

  record.httpStatus = response.status;
  if (!response.ok) {
    record.safeProviderError = await safeHttpError(response, apiKey);
    print(record);
    process.exit(1);
  }

  let payload;
  try { payload = await response.json(); }
  catch { record.safeProviderError = "HTTP 2xx but response body was not valid JSON"; print(record); process.exit(1); }
  const text = payload?.candidates?.[0]?.content?.parts?.map(part => part?.text).filter(value => typeof value === "string").join("");
  record.responsePresent = typeof text === "string" && text.trim().length > 0;
  if (!record.responsePresent) {
    record.safeProviderError = "HTTP 2xx but no non-empty candidate text was returned";
    print(record);
    process.exit(1);
  }
  record.result = stage.validate(text) ? "PASS" : "FAIL";
  if (record.result === "FAIL") record.safeProviderError = stage.number >= 3 ? "HTTP 2xx but output failed JSON/schema validation" : "HTTP 2xx but output was empty";
  print(record);
  if (record.result === "FAIL") process.exit(1);
}

function sanitize(value) {
  return String(value).replaceAll(apiKey, "[REDACTED]").replace(/[\u0000-\u001f\u007f]/gu, " ").slice(0, 500) || "Provider request failed";
}

async function safeHttpError(response, secret) {
  let message = `HTTP ${response.status} ${response.statusText}`;
  try {
    const data = await response.json();
    if (typeof data?.error?.message === "string") message = data.error.message;
    else if (typeof data?.error?.status === "string") message = `${data.error.status} (HTTP ${response.status})`;
  } catch { /* Keep the HTTP status-only diagnostic. */ }
  return sanitize(message.replaceAll(secret, "[REDACTED]"));
}

function print(record) {
  process.stdout.write(`${JSON.stringify(record)}\n`);
}

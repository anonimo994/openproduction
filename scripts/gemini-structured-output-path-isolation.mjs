import { Buffer } from "node:buffer";

const model = "gemini-3.8-flash";
const apiKey = process.env.VERTORIA_NARRATIVE_AI_API_KEY;
const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`;
const prompt = "Return a JSON object with answer set to OK.";
const jsonSchema = {
  type: "object",
  properties: { answer: { type: "string" } },
  required: ["answer"],
  additionalProperties: false,
};
// REST Schema uses the API's Type enum representation, unlike JSON Schema.
const responseSchema = {
  type: "OBJECT",
  properties: { answer: { type: "STRING" } },
  required: ["answer"],
  additionalProperties: false,
};

if (!apiKey) {
  process.stderr.write("Structured-output diagnostic stopped: server-side API key unavailable.\n");
  process.exit(2);
}

const baseConfig = { thinkingConfig: { thinkingLevel: "low" }, responseMimeType: "application/json", maxOutputTokens: 256 };
const callA = {
  name: "CALL_A_MIME_ONLY",
  body: { contents: [{ parts: [{ text: prompt }] }], generationConfig: baseConfig },
  mechanism: "responseMimeType only",
  schema: undefined,
};
const callB = {
  name: "CALL_B_RESPONSE_JSON_SCHEMA",
  body: { contents: [{ parts: [{ text: prompt }] }], generationConfig: { ...baseConfig, responseJsonSchema: jsonSchema } },
  mechanism: "responseMimeType + responseJsonSchema",
  schema: jsonSchema,
};
const callC = {
  name: "CALL_C_RESPONSE_SCHEMA",
  body: { contents: [{ parts: [{ text: prompt }] }], generationConfig: { ...baseConfig, responseSchema } },
  mechanism: "responseMimeType + responseSchema",
  schema: responseSchema,
};

const resultA = await run(callA, false);
if (resultA.result !== "PASS") process.exit(1);

const resultB = await run(callB, true);
if (resultB.result === "PASS") process.exit(0);

const resultC = await run(callC, true);
if (resultC.result !== "PASS") process.exit(1);

async function run(call, requireSchemaMatch) {
  const record = {
    call: call.name,
    model,
    topLevelRequestKeys: Object.keys(call.body),
    generationConfigKeys: Object.keys(call.body.generationConfig),
    structuredOutputMechanism: call.mechanism,
    schemaBytes: call.schema ? Buffer.byteLength(JSON.stringify(call.schema)) : 0,
    inputBytes: Buffer.byteLength(prompt),
    httpStatus: "NO_RESPONSE",
    responsePresent: false,
    jsonParse: "NOT_RUN",
    schema: requireSchemaMatch ? "FAIL" : "NOT_APPLICABLE",
    result: "FAIL",
    safeGeminiError: "NONE",
  };
  let response;
  try {
    response = await fetch(endpoint, {
      method: "POST",
      headers: { "content-type": "application/json", "x-goog-api-key": apiKey },
      body: JSON.stringify(call.body),
      signal: AbortSignal.timeout(45_000),
    });
  } catch (error) {
    record.safeGeminiError = sanitize(error instanceof Error ? error.message : "Network request failed");
    print(record);
    return record;
  }
  record.httpStatus = response.status;
  if (!response.ok) {
    record.safeGeminiError = await readSafeError(response);
    print(record);
    return record;
  }
  let payload;
  try { payload = await response.json(); }
  catch {
    record.safeGeminiError = "HTTP 2xx but provider response body was not JSON";
    record.jsonParse = "FAIL";
    print(record);
    return record;
  }
  const text = payload?.candidates?.[0]?.content?.parts?.map(part => part?.text).filter(value => typeof value === "string").join("");
  record.responsePresent = typeof text === "string" && text.trim().length > 0;
  if (!record.responsePresent) {
    record.safeGeminiError = "HTTP 2xx but no non-empty candidate text was returned";
    print(record);
    return record;
  }
  let value;
  try { value = JSON.parse(text); record.jsonParse = "PASS"; }
  catch { record.jsonParse = "FAIL"; record.safeGeminiError = "HTTP 2xx but generated text was not parseable JSON"; print(record); return record; }
  if (requireSchemaMatch) {
    record.schema = value && typeof value === "object" && !Array.isArray(value) && typeof value.answer === "string" && Object.keys(value).length === 1 ? "PASS" : "FAIL";
  }
  record.result = record.jsonParse === "PASS" && (!requireSchemaMatch || record.schema === "PASS") ? "PASS" : "FAIL";
  if (record.result === "FAIL") record.safeGeminiError = "HTTP 2xx but generated JSON did not match the expected shape";
  print(record);
  return record;
}

async function readSafeError(response) {
  let message = `HTTP ${response.status} ${response.statusText}`;
  try {
    const body = await response.json();
    if (typeof body?.error?.message === "string") message = body.error.message;
    else if (typeof body?.error?.status === "string") message = `${body.error.status} (HTTP ${response.status})`;
  } catch { /* Keep the HTTP status-only diagnostic. */ }
  return sanitize(message);
}

function sanitize(value) {
  return String(value).replaceAll(apiKey, "[REDACTED]").replaceAll(prompt, "[SYNTHETIC_PROMPT]").replace(/[\u0000-\u001f\u007f]/gu, " ").slice(0, 500) || "Provider request failed";
}

function print(record) {
  process.stdout.write(`${JSON.stringify(record)}\n`);
}

import assert from "node:assert/strict";
import { isDeepStrictEqual } from "node:util";
import { GoogleGenAI } from "@google/genai";
import { GEMINI_NARRATIVE_FACT_TRANSPORT_SCHEMA } from "../dist/packages/core/src/infrastructure/narrative-provider-contract.js";
import { GeminiNarrativeReasoningProvider, buildGeminiGenerateContentBody } from "../dist/packages/core/src/infrastructure/gemini-narrative-reasoning-provider.js";
import { parseProviderNarrativeResponse } from "../dist/packages/core/src/infrastructure/narrative-provider-contract.js";

const MODEL = "gemini-3.8-flash";
const REST_THINKING_LEVEL = "low";
const SDK_THINKING_LEVEL = "LOW";
const LIVE_CONTROL = {
  type: "object",
  properties: { proposals: { type: "array", items: { type: "object" } } },
  required: ["proposals"],
};
const propertyNames = Object.keys(GEMINI_NARRATIVE_FACT_TRANSPORT_SCHEMA.properties.proposals.items.properties);
const itemSchema = GEMINI_NARRATIVE_FACT_TRANSPORT_SCHEMA.properties.proposals.items;
const fullEvidenceSchema = itemSchema.properties.evidenceClaims;
const evidencePropertyNames = Object.keys(fullEvidenceSchema.items.properties);
const variants = makeVariants();

function makeVariants() {
  const result = new Map();
  const base10Names = propertyNames.filter((name) => name !== "evidenceClaims");
  const base10Properties = Object.fromEntries(base10Names.map((name) => [name, itemSchema.properties[name]]));
  result.set("call1", makeSubset([propertyNames[0]]));
  const split = Math.ceil(propertyNames.length / 2);
  result.set("A", makeSubset(propertyNames.slice(0, split)));
  result.set("B", makeSubset(propertyNames.slice(split)));
  result.set("A1", makeSubset(propertyNames.slice(0, Math.ceil(split / 2))));
  result.set("A2", makeSubset(propertyNames.slice(Math.ceil(split / 2), split)));
  result.set("B1", makeSubset(propertyNames.slice(split, split + Math.ceil((propertyNames.length - split) / 2))));
  result.set("B2", makeSubset(propertyNames.slice(split + Math.ceil((propertyNames.length - split) / 2))));
  for (const name of propertyNames) result.set(`field:${name}`, makeSubset([name]));
  result.set("A-plus-first-B", makeSubset([...propertyNames.slice(0, split), propertyNames[split]]));
  result.set("A-plus-half-B", makeSubset([...propertyNames.slice(0, split), ...propertyNames.slice(split, split + Math.ceil((propertyNames.length - split) / 2))]));
  result.set("FULL-without-evidenceClaims", makeSubset(propertyNames.filter((name) => name !== "evidenceClaims")));
  result.set("FULL", structuredClone(GEMINI_NARRATIVE_FACT_TRANSPORT_SCHEMA));
  result.set("BASE10", makeDiagnosticSchema(base10Properties));
  result.set("BASE10_CONTROL", makeDiagnosticSchema(base10Properties));
  result.set("BASE10_MAX30", makeDiagnosticSchema(base10Properties, Object.keys(base10Properties), { maxItems: 30 }));
  result.set("BASE10_MAX10", makeDiagnosticSchema(base10Properties, Object.keys(base10Properties), { maxItems: 10 }));
  const base11Properties = { ...base10Properties, x: { type: "string" } };
  result.set("BASE11_X_MAX30", makeDiagnosticSchema(base11Properties, Object.keys(base11Properties), { maxItems: 30 }));
  const controlArrayProperties = { ...base10Properties, testArray: { type: "array", items: { type: "string" } } };
  result.set("CONTROL_ARRAY", makeDiagnosticSchema(controlArrayProperties));
  result.set("CONTROL_ARRAY_MAX30", makeControlArrayVariant(base10Properties, 30));
  result.set("CONTROL_ARRAY_MAX10", makeControlArrayVariant(base10Properties, 10));
  result.set("E0", makeEvidenceVariant({ type: "string" }));
  result.set("E1", makeEvidenceVariant({ type: "array", items: { type: "string" } }));
  result.set("E2", makeEvidenceVariant({
    type: "array", minItems: fullEvidenceSchema.minItems, maxItems: fullEvidenceSchema.maxItems,
    items: { type: "object", properties: { [evidencePropertyNames[0]]: fullEvidenceSchema.items.properties[evidencePropertyNames[0]] }, required: [evidencePropertyNames[0]], additionalProperties: fullEvidenceSchema.items.additionalProperties },
  }));
  const evidenceSplit = Math.ceil(evidencePropertyNames.length / 2);
  result.set("E_HALF_A", makeEvidenceVariant(makeEvidenceObjectArray(evidencePropertyNames.slice(0, evidenceSplit))));
  result.set("E_HALF_B", makeEvidenceVariant(makeEvidenceObjectArray(evidencePropertyNames.slice(evidenceSplit))));
  result.set("E_A1", makeEvidenceVariant(makeEvidenceObjectArray(evidencePropertyNames.slice(0, 1))));
  result.set("E_A2", makeEvidenceVariant(makeEvidenceObjectArray(evidencePropertyNames.slice(1, evidenceSplit))));
  result.set("E_COMBO", makeEvidenceVariant(makeEvidenceObjectArray([evidencePropertyNames[0], evidencePropertyNames[2]])));
  result.set("E_FULL", makeEvidenceVariant(fullEvidenceSchema));
  const v1Properties = { ...base10Properties, testField11: { type: "string" } };
  result.set("V1", makeDiagnosticSchema(v1Properties));
  result.set("V1_WITH_MAX_ITEMS", makeDiagnosticSchema(v1Properties, Object.keys(v1Properties), { maxItems: 30 }));
  result.set("E0_FIELD11_NO_MAX_ITEMS", makeDiagnosticSchema({ ...base10Properties, evidenceClaims: { type: "string" } }));
  const v2Properties = { ...base10Properties };
  delete v2Properties.shortRationale;
  v2Properties.evidenceClaims = { type: "string" };
  result.set("V2", makeDiagnosticSchema(v2Properties));
  result.set("V3", makeDiagnosticSchema({ ...base10Properties, x: { type: "string" } }));
  result.set("V4", makeDiagnosticSchema(Object.fromEntries(Array.from({ length: 11 }, (_, index) => [`f${index + 1}`, { type: "string" }]))));
  result.set("V5", makeDiagnosticSchema({ ...base10Properties, x: { type: "string" } }, base10Names));
  const baseSplit = Math.ceil(base10Names.length / 2);
  result.set("BASE_A_PLUS_X", makeDiagnosticSchema({ ...Object.fromEntries(base10Names.slice(0, baseSplit).map((name) => [name, base10Properties[name]])), x: { type: "string" } }));
  result.set("BASE_B_PLUS_X", makeDiagnosticSchema({ ...Object.fromEntries(base10Names.slice(baseSplit).map((name) => [name, base10Properties[name]])), x: { type: "string" } }));
  return result;
}

function makeDiagnosticSchema(properties, required = Object.keys(properties), options = {}) {
  return {
    type: "object",
    properties: { proposals: { type: "array", ...(options.maxItems !== undefined ? { maxItems: options.maxItems } : {}), items: { type: "object", properties, required: [...required], additionalProperties: false } } },
    required: ["proposals"],
    additionalProperties: false,
  };
}

function makeControlArrayVariant(base10Properties, maxItems) {
  return makeDiagnosticSchema({
    ...base10Properties,
    testArray: { type: "array", ...(maxItems === undefined ? {} : { maxItems }), items: { type: "string" } },
  });
}

function makeSubset(names) {
  const properties = Object.fromEntries(names.map((name) => [name, itemSchema.properties[name]]));
  return {
    type: "object",
    properties: {
      proposals: {
        type: "array",
        items: { type: "object", properties, required: [...names], additionalProperties: false },
      },
    },
    required: ["proposals"],
    additionalProperties: false,
  };
}

function makeEvidenceObjectArray(names) {
  return {
    type: fullEvidenceSchema.type,
    ...(fullEvidenceSchema.minItems !== undefined ? { minItems: fullEvidenceSchema.minItems } : {}),
    ...(fullEvidenceSchema.maxItems !== undefined ? { maxItems: fullEvidenceSchema.maxItems } : {}),
    items: {
      type: fullEvidenceSchema.items.type,
      properties: Object.fromEntries(names.map((name) => [name, fullEvidenceSchema.items.properties[name]])),
      required: [...names],
      additionalProperties: fullEvidenceSchema.items.additionalProperties,
    },
  };
}

function makeEvidenceVariant(evidenceSchema) {
  const properties = Object.fromEntries(propertyNames.filter((name) => name !== "evidenceClaims").map((name) => [name, itemSchema.properties[name]]));
  if (evidenceSchema !== undefined) properties.evidenceClaims = evidenceSchema;
  const orderedProperties = Object.fromEntries(propertyNames.filter((name) => Object.hasOwn(properties, name)).map((name) => [name, properties[name]]));
  return {
    type: "object",
    properties: { proposals: { type: "array", maxItems: 30, items: { type: "object", properties: orderedProperties, required: Object.keys(orderedProperties), additionalProperties: false } } },
    required: ["proposals"],
    additionalProperties: false,
  };
}

function inspect(schema) {
  const nodes = [];
  const errors = [];
  const emptyObjects = [];
  const enumNodes = [];
  const allowedTypes = new Set(["object", "array", "string", "number", "integer", "boolean", "null"]);
  const visit = (node, path = "$", parentType = undefined) => {
    if (!node || typeof node !== "object" || Array.isArray(node)) {
      errors.push({ path, kind: "NODE_NOT_SCHEMA_OBJECT" });
      return;
    }
    const keys = Object.keys(node);
    const types = Array.isArray(node.type) ? node.type : [node.type];
    nodes.push({
      path,
      type: node.type,
      required: node.required,
      enum: node.enum,
      items: node.items,
      properties: node.properties,
      additionalProperties: node.additionalProperties,
      minimum: node.minimum,
      maximum: node.maximum,
      minItems: node.minItems,
      maxItems: node.maxItems,
    });
    if (!types.length || types.some((type) => !allowedTypes.has(type)) || new Set(types).size !== types.length) errors.push({ path, kind: "INVALID_TYPE_FORM", types });
    const object = types.includes("object");
    const array = types.includes("array");
    const numeric = types.includes("number") || types.includes("integer");
    if (node.type === undefined) errors.push({ path, kind: "MISSING_TYPE" });
    if (object) {
      if (!node.properties || typeof node.properties !== "object" || Array.isArray(node.properties)) errors.push({ path, kind: "OBJECT_PROPERTIES_MISSING_OR_INVALID" });
      const props = node.properties && typeof node.properties === "object" && !Array.isArray(node.properties) ? node.properties : {};
      if (Object.keys(props).length === 0) emptyObjects.push({ path, type: node.type, propertiesCount: 0, additionalProperties: node.additionalProperties, classification: "SOSPECHOSO_PRIORITARIO" });
      if (Array.isArray(node.required)) {
        if (new Set(node.required).size !== node.required.length) errors.push({ path, kind: "DUPLICATE_REQUIRED", required: node.required });
        for (const name of node.required) if (typeof name !== "string" || !Object.hasOwn(props, name)) errors.push({ path, kind: "INVALID_REQUIRED_REFERENCE", name });
      } else if (node.required !== undefined) errors.push({ path, kind: "REQUIRED_NOT_ARRAY" });
      for (const [name, child] of Object.entries(props)) {
        if (!child || typeof child !== "object" || Array.isArray(child) || Object.keys(child).length === 0) errors.push({ path: `${path}.properties.${name}`, kind: "EMPTY_OR_INVALID_PROPERTY_SCHEMA" });
        else visit(child, `${path}.properties.${name}`, node.type);
      }
    } else if (node.properties !== undefined || node.required !== undefined || node.additionalProperties !== undefined) {
      errors.push({ path, kind: "OBJECT_KEYWORD_ON_NON_OBJECT", parentType });
    }
    if (array) {
      if (!Object.hasOwn(node, "items")) errors.push({ path, kind: "ARRAY_ITEMS_MISSING" });
      else visit(node.items, `${path}.items`, node.type);
    } else if (node.items !== undefined || node.minItems !== undefined || node.maxItems !== undefined) errors.push({ path, kind: "ARRAY_KEYWORD_ON_NON_ARRAY" });
    if (node.additionalProperties !== undefined && typeof node.additionalProperties !== "boolean") visit(node.additionalProperties, `${path}.additionalProperties`, node.type);
    if (node.enum !== undefined) {
      const values = node.enum;
      enumNodes.push({ path, type: node.type, count: Array.isArray(values) ? values.length : null, valueTypes: Array.isArray(values) ? [...new Set(values.map((value) => value === null ? "null" : typeof value))] : [] });
      if (!Array.isArray(values) || values.length === 0) errors.push({ path, kind: "INVALID_ENUM" });
      else {
        if (new Set(values.map((value) => `${typeof value}:${String(value)}`)).size !== values.length) errors.push({ path, kind: "DUPLICATE_ENUM_VALUE" });
        if (values.includes("USER_CONFIRMED")) errors.push({ path, kind: "FORBIDDEN_USER_CONFIRMED" });
        if (values.some((value) => value === null || value === undefined || (typeof value === "number" && !Number.isFinite(value)))) errors.push({ path, kind: "INVALID_ENUM_VALUE" });
        if (values.some((value) => !types.some((type) => (type === "null" && value === null) || (type === "string" && typeof value === "string") || ((type === "number" || type === "integer") && typeof value === "number" && Number.isFinite(value)) || (type === "boolean" && typeof value === "boolean")))) errors.push({ path, kind: "ENUM_TYPE_MISMATCH" });
      }
    }
    if ((node.minimum !== undefined || node.maximum !== undefined) && !numeric) errors.push({ path, kind: "NUMERIC_BOUND_ON_NON_NUMERIC" });
    if (node.minimum !== undefined && node.maximum !== undefined && node.minimum > node.maximum) errors.push({ path, kind: "INVERTED_NUMERIC_BOUNDS" });
    if ((node.minItems !== undefined || node.maxItems !== undefined) && !array) errors.push({ path, kind: "ARRAY_BOUND_ON_NON_ARRAY" });
    if (node.minItems !== undefined && node.maxItems !== undefined && node.minItems > node.maxItems) errors.push({ path, kind: "INVERTED_ARRAY_BOUNDS" });
  };
  visit(schema);
  const requiredCount = nodes.reduce((sum, node) => sum + (Array.isArray(node.required) ? node.required.length : 0), 0);
  return { nodes, errors, emptyObjects, enumNodes, requiredCount };
}

function serializationAudit(value) {
  const counts = { undefined: 0, nonFinite: 0, functions: 0, symbols: 0, nonPlainObjects: 0 };
  const visit = (node) => {
    if (node === undefined) counts.undefined++;
    else if (typeof node === "number" && !Number.isFinite(node)) counts.nonFinite++;
    else if (typeof node === "function") counts.functions++;
    else if (typeof node === "symbol") counts.symbols++;
    else if (node && typeof node === "object") {
      const proto = Object.getPrototypeOf(node);
      if (proto !== Object.prototype && proto !== Array.prototype && proto !== null) counts.nonPlainObjects++;
      for (const key of Reflect.ownKeys(node)) visit(node[key]);
    }
  };
  visit(value);
  const json = JSON.stringify(value);
  const parsed = JSON.parse(json);
  return { counts, bytes: Buffer.byteLength(json, "utf8"), roundTripEqual: isDeepStrictEqual(parsed, value), json };
}

function featureDiff() {
  const descriptors = [];
  const walk = (node, path = "$") => {
    if (Array.isArray(node.type) && node.type.includes("null")) descriptors.push({ path, feature: `nullable union ${JSON.stringify(node.type)}` });
    if (node.enum) descriptors.push({ path, feature: `enum ${node.enum.length} values` });
    if (node.additionalProperties !== undefined) descriptors.push({ path, feature: `additionalProperties=${node.additionalProperties}` });
    if (node.minimum !== undefined || node.maximum !== undefined) descriptors.push({ path, feature: `numeric bounds ${node.minimum ?? "-∞"}..${node.maximum ?? "∞"}` });
    if (node.minItems !== undefined || node.maxItems !== undefined) descriptors.push({ path, feature: `array bounds ${node.minItems ?? 0}..${node.maxItems ?? "∞"}` });
    if (node.properties) for (const [name, child] of Object.entries(node.properties)) walk(child, `${path}.properties.${name}`);
    if (node.items) walk(node.items, `${path}.items`);
  };
  descriptors.push({ path: "$.properties.proposals", feature: "proposals wrapper property" });
  descriptors.push({ path: "$.properties.proposals", feature: "array" });
  descriptors.push({ path: "$.properties.proposals.items", feature: "proposal item object" });
  walk(GEMINI_NARRATIVE_FACT_TRANSPORT_SCHEMA);
  return descriptors;
}

function normalize(value) {
  if (Array.isArray(value)) return value.map(normalize);
  if (value && typeof value === "object") return Object.fromEntries(Object.keys(value).sort().map((key) => [key, normalize(value[key])]));
  return value;
}

function matchesSchema(value, schema) {
  const types = Array.isArray(schema.type) ? schema.type : [schema.type];
  const typeMatches = types.some((type) => type === "null" ? value === null
    : type === "object" ? value !== null && typeof value === "object" && !Array.isArray(value)
      : type === "array" ? Array.isArray(value)
        : type === "integer" ? Number.isInteger(value)
          : type === "number" ? typeof value === "number" && Number.isFinite(value)
            : type === "boolean" ? typeof value === "boolean"
              : type === "string" ? typeof value === "string" : false);
  if (!typeMatches) return false;
  if (schema.enum && !schema.enum.some((item) => isDeepStrictEqual(item, value))) return false;
  if (typeof value === "number" && ((schema.minimum !== undefined && value < schema.minimum) || (schema.maximum !== undefined && value > schema.maximum))) return false;
  if (Array.isArray(value)) {
    if (schema.minItems !== undefined && value.length < schema.minItems) return false;
    if (schema.maxItems !== undefined && value.length > schema.maxItems) return false;
    if (schema.items && !value.every((item) => matchesSchema(item, schema.items))) return false;
  }
  if (value && typeof value === "object" && !Array.isArray(value)) {
    const props = schema.properties ?? {};
    if (Array.isArray(schema.required) && !schema.required.every((name) => Object.hasOwn(value, name))) return false;
    if (schema.additionalProperties === false && Object.keys(value).some((name) => !Object.hasOwn(props, name))) return false;
    for (const [name, childSchema] of Object.entries(props)) if (Object.hasOwn(value, name) && !matchesSchema(value[name], childSchema)) return false;
    if (schema.additionalProperties && typeof schema.additionalProperties === "object") {
      for (const [name, child] of Object.entries(value)) if (!Object.hasOwn(props, name) && !matchesSchema(child, schema.additionalProperties)) return false;
    }
  }
  return true;
}

async function sdkOffline(schema) {
  let captured;
  const transport = async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    const body = JSON.parse(String(init?.body ?? "{}"));
    captured = { url: `${url.origin}${url.pathname}`, method: init?.method, body };
    return new Response(JSON.stringify({ candidates: [{ content: { role: "model", parts: [{ text: "{\"proposals\":[]}" }] } }] }), { status: 200, headers: { "content-type": "application/json" } });
  };
  const client = new GoogleGenAI({ apiKey: "OFFLINE_DUMMY_KEY", apiVersion: "v1beta", httpOptions: { fetch: transport } });
  await client.models.generateContent({ model: MODEL, contents: "Devuelve un objeto JSON válido con la lista proposals vacía.", config: { responseMimeType: "application/json", responseJsonSchema: schema, thinkingConfig: { thinkingLevel: SDK_THINKING_LEVEL }, maxOutputTokens: 4096 } });
  assert.ok(captured, "SDK did not produce an offline transport request");
  const restBody = buildGeminiGenerateContentBody({ contextId: "NFCX_SYNTHETIC_OFFLINE", projectId: "P_SYNTHETIC", workIds: [], source: { sourceId: "SRC_SYNTHETIC", displayName: "Synthetic" }, blocks: [], entities: [], effectiveMentions: [], supportedPredicates: [] }, MODEL, 4096, schema);
  const sdkForRest = structuredClone(captured.body);
  sdkForRest.generationConfig.thinkingConfig = { thinkingLevel: REST_THINKING_LEVEL };
  return isDeepStrictEqual(normalize(sdkForRest.generationConfig), normalize(restBody.generationConfig));
}

async function runOffline() {
  const fullLint = inspect(GEMINI_NARRATIVE_FACT_TRANSPORT_SCHEMA);
  const serialization = serializationAudit(GEMINI_NARRATIVE_FACT_TRANSPORT_SCHEMA);
  const all = [];
  for (const [name, schema] of variants) {
    const lint = inspect(schema);
    const serialized = serializationAudit(schema);
    const sdkRestMatch = await sdkOffline(schema);
    all.push({ name, properties: Object.keys(schema.properties.proposals.items.properties), schemaBytes: serialized.bytes, lintErrors: lint.errors, roundTripEqual: serialized.roundTripEqual, sdkRestMatch, emptyOutputSchemaValid: matchesSchema({ proposals: [] }, schema) });
  }
  const flattenedPropertyCount = countProperties(GEMINI_NARRATIVE_FACT_TRANSPORT_SCHEMA);
  const enumTotal = fullLint.enumNodes.reduce((sum, entry) => sum + (entry.count ?? 0), 0);
  const baselineBytes = Buffer.byteLength(JSON.stringify(LIVE_CONTROL), "utf8");
  const report = {
    phase: "OFFLINE_COMPLETE",
    fullSchemaBytes: serialization.bytes,
    fullSchemaNodeCount: fullLint.nodes.length,
    totalPropertyDeclarations: flattenedPropertyCount,
    proposalPropertyNames: propertyNames,
    objectSchemaCount: fullLint.nodes.filter((node) => (Array.isArray(node.type) ? node.type : [node.type]).includes("object")).length,
    emptyObjectSchemaCount: fullLint.emptyObjects.length,
    emptyObjects: fullLint.emptyObjects,
    invalidRequiredReferences: fullLint.errors.filter((item) => item.kind === "INVALID_REQUIRED_REFERENCE" || item.kind === "DUPLICATE_REQUIRED" || item.kind === "REQUIRED_NOT_ARRAY" || item.kind === "OBJECT_KEYWORD_ON_NON_OBJECT").length,
    invalidRequiredDetails: fullLint.errors.filter((item) => item.kind.includes("REQUIRED") || item.kind === "OBJECT_KEYWORD_ON_NON_OBJECT"),
    invalidEnums: fullLint.errors.filter((item) => item.kind.includes("ENUM")).length,
    enums: fullLint.enumNodes,
    enumValueCount: enumTotal,
    maximumEnumSize: Math.max(0, ...fullLint.enumNodes.map((entry) => entry.count ?? 0)),
    invalidArraySchemas: fullLint.errors.filter((item) => item.kind.includes("ARRAY_")).length,
    invalidAdditionalProperties: fullLint.errors.filter((item) => item.path.endsWith(".additionalProperties") || item.kind === "OBJECT_PROPERTIES_MISSING_OR_INVALID").length,
    lintErrorCount: fullLint.errors.length,
    lintErrors: fullLint.errors,
    jsonSerialization: { ...serialization.counts, roundTripEqual: serialization.roundTripEqual },
    baseline110ControlBytes: baselineBytes,
    orderedSchemaFeatureDiff: featureDiff(),
    offlineVariants: all,
    offlineGatePass: fullLint.errors.length === 0 && fullLint.emptyObjects.length === 0 && Object.values(serialization.counts).every((count) => count === 0) && serialization.roundTripEqual && all.every((item) => item.lintErrors.length === 0 && item.roundTripEqual && item.sdkRestMatch && item.emptyOutputSchemaValid),
  };
  console.log(JSON.stringify(report, null, 2));
  if (!report.offlineGatePass) process.exitCode = 2;
}

function countProperties(schema) {
  let count = 0;
  const visit = (node) => {
    if (!node || typeof node !== "object") return;
    if (node.properties && typeof node.properties === "object") {
      count += Object.keys(node.properties).length;
      Object.values(node.properties).forEach(visit);
    }
    if (node.items) visit(node.items);
  };
  visit(schema);
  return count;
}

function shapeMetrics(schema) {
  let maxDepth = 0, arrays = 0, objects = 0, enums = 0;
  const visit = (node, depth = 1) => {
    if (!node || typeof node !== "object" || Array.isArray(node)) return;
    maxDepth = Math.max(maxDepth, depth);
    const types = Array.isArray(node.type) ? node.type : [node.type];
    if (types.includes("array")) arrays++;
    if (types.includes("object")) objects++;
    if (Array.isArray(node.enum)) enums++;
    for (const child of Object.values(node.properties ?? {})) visit(child, depth + 1);
    if (node.items) visit(node.items, depth + 1);
    if (node.additionalProperties && typeof node.additionalProperties === "object") visit(node.additionalProperties, depth + 1);
  };
  visit(schema);
  return { bytes: Buffer.byteLength(JSON.stringify(schema), "utf8"), maxDepth, arrays, objects, enums, nodes: inspect(schema).nodes.length };
}

function evidenceVariantReport(name, schema, live = undefined) {
  const metrics = shapeMetrics(schema);
  const proposalProperties = schema.properties.proposals.items.properties;
  const evidence = proposalProperties.evidenceClaims;
  const internalFields = evidence?.items?.properties ? Object.keys(evidence.items.properties) : [];
  const evidenceBytes = evidence === undefined ? 0 : Buffer.byteLength(JSON.stringify(evidence), "utf8");
  return {
    variante: name,
    camposProposal: Object.keys(proposalProperties).length,
    camposInternosEvidenceClaims: internalFields,
    cantidadCamposInternosEvidenceClaims: internalFields.length,
    bytesSchemaCompleto: metrics.bytes,
    bytesEvidenceClaims: evidenceBytes,
    profundidad: metrics.maxDepth,
    nodos: metrics.nodes,
    arrays: metrics.arrays,
    objetos: metrics.objects,
    enums: metrics.enums,
    ...(live ? { http: live.http, jsonParse: live.jsonParse, schemaParse: live.schemaParse, errorSeguro: live.safeError } : {}),
  };
}

async function runEvidenceOffline(emitReport = true) {
  const offlineNames = ["BASE10", "E0", "E1", "E2", "E_HALF_A", "E_HALF_B", "E_FULL"];
  const results = [];
  let pass = true;
  for (const name of offlineNames) {
    const schema = variants.get(name);
    const lint = inspect(schema);
    const serialized = serializationAudit(schema);
    const sdkRestMatch = await sdkOffline(schema);
    const fixtureValid = matchesSchema({ proposals: [] }, schema);
    const itemProps = schema.properties.proposals.items.properties;
    const requiredConsistent = schema.properties.proposals.items.required.every((field) => Object.hasOwn(itemProps, field))
      && (!itemProps.evidenceClaims || itemProps.evidenceClaims.type !== "array" || !itemProps.evidenceClaims.items?.properties
        || itemProps.evidenceClaims.items.required.every((field) => Object.hasOwn(itemProps.evidenceClaims.items.properties, field)));
    const result = { variante: name, lint: lint.errors.length === 0 ? "PASS" : "FAIL", serializacionJson: serialized.roundTripEqual ? "PASS" : "FAIL", requiredConsistente: requiredConsistent ? "PASS" : "FAIL", harnessSdkRest: sdkRestMatch ? "PASS" : "FAIL", fixtureVacioValido: fixtureValid ? "PASS" : "FAIL", errores: lint.errors };
    results.push(result);
    if (lint.errors.length || !serialized.roundTripEqual || !requiredConsistent || !sdkRestMatch || !fixtureValid) pass = false;
  }
  const evidenceMetrics = shapeMetrics(fullEvidenceSchema);
  const report = {
    fase: "VALIDACION_OFFLINE",
    evidenceClaimsReal: {
      ruta: "$.properties.proposals.items.properties.evidenceClaims",
      type: fullEvidenceSchema.type,
      items: fullEvidenceSchema.items.type,
      propiedadesItem: Object.keys(fullEvidenceSchema.items.properties),
      requiredItem: fullEvidenceSchema.items.required,
      arraysInternos: evidenceMetrics.arrays,
      objetosInternos: evidenceMetrics.objects,
      enums: evidenceMetrics.enums,
      nullability: [],
      additionalPropertiesArray: undefined,
      additionalPropertiesItem: fullEvidenceSchema.items.additionalProperties,
      profundidad: evidenceMetrics.maxDepth,
      bytesSerializados: evidenceMetrics.bytes,
      nodos: evidenceMetrics.nodes,
    },
    variantes: results,
    gateOffline: pass ? "PASS" : "FAIL",
  };
  if (emitReport) console.log(JSON.stringify(report, null, 2));
  if (!pass) process.exitCode = 2;
  return pass;
}

async function runEvidenceLive(name) {
  const allowedNames = ["E0", "E1", "E2", "E_HALF_A", "E_HALF_B", "E_A1", "E_A2", "E_COMBO"];
  if (!allowedNames.includes(name)) throw new Error(`Variante live no autorizada por el plan adaptativo: ${name}`);
  const apiKey = process.env.VERTORIA_NARRATIVE_AI_API_KEY;
  if (!apiKey) throw new Error("VERTORIA_NARRATIVE_AI_API_KEY no está disponible en este proceso dedicado");
  const schema = variants.get(name);
  const lint = inspect(schema);
  const serialized = serializationAudit(schema);
  assert.equal(lint.errors.length, 0, "Se bloqueó una variante inválida antes de la llamada live");
  assert.equal(serialized.roundTripEqual, true);
  assert.equal(await sdkOffline(schema), true, "Falló la comparación offline SDK/REST");
  const body = {
    contents: [{ role: "user", parts: [{ text: "Devuelve un objeto JSON válido que cumpla el esquema proporcionado. Si es necesario, usa una lista proposals vacía." }] }],
    generationConfig: { responseMimeType: "application/json", responseJsonSchema: schema, thinkingConfig: { thinkingLevel: REST_THINKING_LEVEL }, maxOutputTokens: 4096 },
  };
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 60_000);
  let response, payload;
  try {
    response = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${MODEL}:generateContent`, {
      method: "POST", signal: controller.signal, headers: { "content-type": "application/json", "x-goog-api-key": apiKey }, body: JSON.stringify(body),
    });
    payload = await response.json().catch(() => ({}));
  } catch (error) {
    const result = { http: null, jsonParse: "NOT_RUN", schemaParse: "NOT_RUN", safeError: error instanceof Error && error.name === "AbortError" ? "Tiempo de espera agotado" : "Fallo de red" };
    console.log(JSON.stringify(evidenceVariantReport(name, schema, result)));
    return { pass: false };
  } finally {
    clearTimeout(timeout);
  }
  if (!response.ok) {
    const error = payload?.error ?? {};
    const safeError = [error.code, error.status, error.message].filter((value) => value !== undefined).join(" ").replace(/[\u0000-\u001f\u007f]/gu, " ").slice(0, 700) || "El proveedor rechazó la solicitud";
    const result = { http: response.status, jsonParse: "NOT_RUN", schemaParse: "NOT_RUN", safeError };
    console.log(JSON.stringify(evidenceVariantReport(name, schema, result)));
    return { pass: false };
  }
  let parsed;
  try {
    const content = payload?.candidates?.[0]?.content?.parts?.map((part) => part.text).filter((text) => typeof text === "string").join("");
    parsed = JSON.parse(content);
  } catch {
    const result = { http: response.status, jsonParse: "FAIL", schemaParse: "NOT_RUN", safeError: "La respuesta no contiene JSON válido" };
    console.log(JSON.stringify(evidenceVariantReport(name, schema, result)));
    return { pass: false };
  }
  const schemaPass = matchesSchema(parsed, schema);
  const result = { http: response.status, jsonParse: "PASS", schemaParse: schemaPass ? "PASS" : "FAIL", safeError: schemaPass ? null : "La respuesta JSON no satisface la variante" };
  console.log(JSON.stringify({ ...evidenceVariantReport(name, schema, result), uso: payload?.usageMetadata ?? null }));
  return { pass: response.status >= 200 && response.status < 300 && schemaPass };
}

async function runFieldOffline(emitReport = true) {
  const names = ["BASE10", "V1", "V1_WITH_MAX_ITEMS", "V2", "V3", "V4", "V5", "E0_FIELD11_NO_MAX_ITEMS", "BASE_A_PLUS_X", "BASE_B_PLUS_X"];
  const variantsReport = [];
  let pass = true;
  for (const name of names) {
    const schema = variants.get(name);
    const lint = inspect(schema);
    const serialized = serializationAudit(schema);
    const sdkRestMatch = await sdkOffline(schema);
    const requiredConsistent = lint.errors.every((error) => !["INVALID_REQUIRED_REFERENCE", "DUPLICATE_REQUIRED", "REQUIRED_NOT_ARRAY"].includes(error.kind));
    const outputValid = matchesSchema({ proposals: [] }, schema);
    const props = schema.properties.proposals.items.properties;
    const result = { variante: name, properties: Object.keys(props).length, required: schema.properties.proposals.items.required.length, bytes: serialized.bytes, lint: lint.errors.length ? "FAIL" : "PASS", serializacionJson: serialized.roundTripEqual ? "PASS" : "FAIL", requiredConsistente: requiredConsistent ? "PASS" : "FAIL", harnessSdkRest: sdkRestMatch ? "PASS" : "FAIL", fixtureVacioValido: outputValid ? "PASS" : "FAIL", errores: lint.errors };
    variantsReport.push(result);
    if (lint.errors.length || !serialized.roundTripEqual || !sdkRestMatch || !requiredConsistent || !outputValid) pass = false;
  }
  if (emitReport) console.log(JSON.stringify({ fase: "VALIDACION_OFFLINE_FIELD_COUNT", gateOffline: pass ? "PASS" : "FAIL", variantes: variantsReport }, null, 2));
  if (!pass) process.exitCode = 2;
  return pass;
}

async function runFieldLive(name) {
  const allowed = ["V1", "V1_WITH_MAX_ITEMS", "V2", "V3", "V4", "V5", "E0_FIELD11_NO_MAX_ITEMS", "BASE_A_PLUS_X", "BASE_B_PLUS_X"];
  if (!allowed.includes(name)) throw new Error(`Variante live no permitida en este diagnóstico: ${name}`);
  const apiKey = process.env.VERTORIA_NARRATIVE_AI_API_KEY;
  if (!apiKey) throw new Error("VERTORIA_NARRATIVE_AI_API_KEY no está disponible en este proceso dedicado");
  const schema = variants.get(name);
  const lint = inspect(schema);
  const serialized = serializationAudit(schema);
  assert.equal(lint.errors.length, 0, "Se bloqueó una variante inválida antes de la llamada live");
  assert.equal(serialized.roundTripEqual, true);
  assert.equal(await sdkOffline(schema), true, "Falló la comparación offline SDK/REST");
  const item = schema.properties.proposals.items;
  const shape = shapeMetrics(schema);
  const body = {
    contents: [{ role: "user", parts: [{ text: "Devuelve un objeto JSON válido que cumpla el esquema. Usa una lista proposals vacía si no necesitas proponer elementos." }] }],
    generationConfig: { responseMimeType: "application/json", responseJsonSchema: schema, thinkingConfig: { thinkingLevel: REST_THINKING_LEVEL }, maxOutputTokens: 4096 },
  };
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 60_000);
  let response, payload;
  try {
    response = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${MODEL}:generateContent`, {
      method: "POST", signal: controller.signal, headers: { "content-type": "application/json", "x-goog-api-key": apiKey }, body: JSON.stringify(body),
    });
    payload = await response.json().catch(() => ({}));
  } catch (error) {
    const output = { variante: name, properties: Object.keys(item.properties).length, required: item.required.length, bytes: serialized.bytes, profundidad: shape.maxDepth, enums: shape.enums, arrays: shape.arrays, objetos: shape.objects, http: null, jsonParse: "NOT_RUN", schemaParse: "NOT_RUN", errorSeguro: error instanceof Error && error.name === "AbortError" ? "Tiempo de espera agotado" : "Fallo de red" };
    console.log(JSON.stringify(output));
    return { pass: false };
  } finally {
    clearTimeout(timeout);
  }
  if (!response.ok) {
    const error = payload?.error ?? {};
    const safeError = [error.code, error.status, error.message].filter((value) => value !== undefined).join(" ").replace(/[\u0000-\u001f\u007f]/gu, " ").slice(0, 700) || "El proveedor rechazó la solicitud";
    console.log(JSON.stringify({ variante: name, properties: Object.keys(item.properties).length, required: item.required.length, bytes: serialized.bytes, profundidad: shape.maxDepth, enums: shape.enums, arrays: shape.arrays, objetos: shape.objects, http: response.status, jsonParse: "NOT_RUN", schemaParse: "NOT_RUN", errorSeguro: safeError }));
    return { pass: false };
  }
  let parsed;
  try {
    const content = payload?.candidates?.[0]?.content?.parts?.map((part) => part.text).filter((text) => typeof text === "string").join("");
    parsed = JSON.parse(content);
  } catch {
    console.log(JSON.stringify({ variante: name, properties: Object.keys(item.properties).length, required: item.required.length, bytes: serialized.bytes, profundidad: shape.maxDepth, enums: shape.enums, arrays: shape.arrays, objetos: shape.objects, http: response.status, jsonParse: "FAIL", schemaParse: "NOT_RUN", errorSeguro: "La respuesta no contiene JSON válido" }));
    return { pass: false };
  }
  const schemaPass = matchesSchema(parsed, schema);
  console.log(JSON.stringify({ variante: name, properties: Object.keys(item.properties).length, required: item.required.length, bytes: serialized.bytes, profundidad: shape.maxDepth, enums: shape.enums, arrays: shape.arrays, objetos: shape.objects, http: response.status, jsonParse: "PASS", schemaParse: schemaPass ? "PASS" : "FAIL", errorSeguro: schemaPass ? null : "La respuesta no satisface la variante", uso: payload?.usageMetadata ?? null }));
  return { pass: response.status >= 200 && response.status < 300 && schemaPass };
}

async function runMaxItemsOffline() {
  const names = ["CONTROL_ARRAY", "CONTROL_ARRAY_MAX30", "CONTROL_ARRAY_MAX10"];
  const results = [];
  let pass = true;
  for (const name of names) {
    const schema = variants.get(name);
    const lint = inspect(schema);
    const serialized = serializationAudit(schema);
    const parsed = JSON.parse(JSON.stringify(schema));
    const sdkRestMatch = await sdkOffline(schema);
    const properties = schema.properties.proposals.items.properties;
    const required = schema.properties.proposals.items.required;
    const validEmpty = matchesSchema({ proposals: [] }, schema);
    const result = {
      variante: name,
      properties: Object.keys(properties).length,
      bytes: serialized.bytes,
      testArray: properties.testArray,
      requiredIncludesTestArray: required.includes("testArray"),
      lint: lint.errors.length === 0 ? "PASS" : "FAIL",
      jsonRoundTrip: isDeepStrictEqual(parsed, schema) ? "PASS" : "FAIL",
      requiredConsistent: required.every((field) => Object.hasOwn(properties, field)) ? "PASS" : "FAIL",
      sdkRestMatch: sdkRestMatch ? "PASS" : "FAIL",
      emptyProposalFixture: validEmpty ? "PASS" : "FAIL",
      errors: lint.errors,
    };
    results.push(result);
    if (lint.errors.length || !isDeepStrictEqual(parsed, schema) || !result.requiredIncludesTestArray || !result.requiredConsistent || !sdkRestMatch || !validEmpty) pass = false;
  }
  console.log(JSON.stringify({ fase: "MAXITEMS_OFFLINE", gateOffline: pass ? "PASS" : "FAIL", variantes: results }, null, 2));
  return pass;
}

async function runMaxItemsLiveCall(name) {
  const apiKey = process.env.VERTORIA_NARRATIVE_AI_API_KEY;
  if (!apiKey) throw new Error("VERTORIA_NARRATIVE_AI_API_KEY no está disponible en este proceso dedicado");
  const schema = variants.get(name);
  const lint = inspect(schema);
  const serialized = serializationAudit(schema);
  assert.equal(lint.errors.length, 0);
  assert.equal(serialized.roundTripEqual, true);
  assert.equal(await sdkOffline(schema), true);
  const body = {
    contents: [{ role: "user", parts: [{ text: "Devuelve un objeto JSON válido que cumpla el esquema proporcionado. Usa una lista proposals vacía y testArray vacío." }] }],
    generationConfig: { responseMimeType: "application/json", responseJsonSchema: schema, thinkingConfig: { thinkingLevel: REST_THINKING_LEVEL }, maxOutputTokens: 4096 },
  };
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 60_000);
  let response;
  let payload;
  try {
    response = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${MODEL}:generateContent`, {
      method: "POST", signal: controller.signal,
      headers: { "content-type": "application/json", "x-goog-api-key": apiKey },
      body: JSON.stringify(body),
    });
    payload = await response.json().catch(() => ({}));
  } catch (error) {
    console.log(JSON.stringify({ call: name, properties: 11, bytes: serialized.bytes, http: null, result: "FAIL", safeError: error instanceof Error && error.name === "AbortError" ? "Tiempo de espera agotado" : "Fallo de red" }));
    return { pass: false, http: null };
  } finally {
    clearTimeout(timeout);
  }
  if (!response.ok) {
    const error = payload?.error ?? {};
    const safeError = [error.code, error.status, error.message].filter((value) => value !== undefined).join(" ").replace(/[\u0000-\u001f\u007f]/gu, " ").slice(0, 700) || "El proveedor rechazó la solicitud";
    console.log(JSON.stringify({ call: name, properties: 11, bytes: serialized.bytes, http: response.status, result: "FAIL", safeError }));
    return { pass: false, http: response.status };
  }
  let parsed;
  try {
    const content = payload?.candidates?.[0]?.content?.parts?.map((part) => part.text).filter((text) => typeof text === "string").join("");
    parsed = JSON.parse(content);
  } catch {
    console.log(JSON.stringify({ call: name, properties: 11, bytes: serialized.bytes, http: response.status, result: "FAIL", safeError: "La respuesta no contiene JSON válido" }));
    return { pass: false, http: response.status };
  }
  const schemaPass = matchesSchema(parsed, schema);
  console.log(JSON.stringify({ call: name, properties: 11, bytes: serialized.bytes, http: response.status, result: schemaPass ? "PASS" : "FAIL", jsonParse: "PASS", schemaParse: schemaPass ? "PASS" : "FAIL", safeError: schemaPass ? null : "La respuesta no satisface la variante", usage: payload?.usageMetadata ?? null }));
  return { pass: schemaPass, http: response.status };
}

async function runMaxItemsDiagnostic() {
  if (!await runMaxItemsOffline()) {
    console.log("MAXITEMS_LIVE_GATE = BLOCKED_OFFLINE_FAILURE");
    process.exitCode = 2;
    return;
  }
  if (!process.env.VERTORIA_NARRATIVE_AI_API_KEY) {
    console.log("MAXITEMS_LIVE_GATE = BLOCKED_SECRET_MISSING");
    process.exitCode = 2;
    return;
  }
  const first = await runMaxItemsLiveCall("CONTROL_ARRAY");
  if (!first.pass) {
    console.log("MAXITEMS_DIAGNOSTIC = ARRAY_INTERACTION_FAILURE; CALLS = 1");
    return;
  }
  const second = await runMaxItemsLiveCall("CONTROL_ARRAY_MAX30");
  if (second.pass || second.http !== 400) {
    console.log(`MAXITEMS_DIAGNOSTIC = ${second.pass ? "MAX30_NOT_REPRODUCED" : "CALL2_FAILURE_NOT_HTTP400"}; CALLS = 2`);
    return;
  }
  const third = await runMaxItemsLiveCall("CONTROL_ARRAY_MAX10");
  console.log(`MAXITEMS_DIAGNOSTIC = ${third.pass ? "MAX10_PASS_VALUE_THRESHOLD_STRONGLY_SUPPORTED" : "MAX10_FAIL_KEYWORD_INTERACTION_CONFIRMED"}; CALLS = 3`);
}

async function runProposalMaxItemsOffline() {
  const names = ["BASE10_CONTROL", "BASE10_MAX30", "BASE10_MAX10", "BASE11_X_MAX30"];
  const results = [];
  let pass = true;
  for (const name of names) {
    const schema = variants.get(name);
    const lint = inspect(schema);
    const serialized = serializationAudit(schema);
    const parsed = JSON.parse(JSON.stringify(schema));
    const sdkRestMatch = await sdkOffline(schema);
    const properties = schema.properties.proposals.items.properties;
    const required = schema.properties.proposals.items.required;
    const result = {
      variante: name,
      fields: Object.keys(properties).length,
      bytes: serialized.bytes,
      proposalsMaxItems: schema.properties.proposals.maxItems ?? null,
      lint: lint.errors.length === 0 ? "PASS" : "FAIL",
      stringifyParse: isDeepStrictEqual(parsed, schema) ? "PASS" : "FAIL",
      requiredConsistent: required.every((field) => Object.hasOwn(properties, field)) ? "PASS" : "FAIL",
      sdkRest: sdkRestMatch ? "PASS" : "FAIL",
      schemaKeywords: collectSchemaKeywords(schema),
      emptyProposalsValid: matchesSchema({ proposals: [] }, schema) ? "PASS" : "FAIL",
    };
    results.push(result);
    if (lint.errors.length || !isDeepStrictEqual(parsed, schema) || !result.requiredConsistent || !sdkRestMatch || result.emptyProposalsValid !== "PASS") pass = false;
  }
  const control = structuredClone(variants.get("BASE10_CONTROL"));
  const max30 = structuredClone(variants.get("BASE10_MAX30"));
  delete max30.properties.proposals.maxItems;
  if (!isDeepStrictEqual(control, max30)) pass = false;
  console.log(JSON.stringify({ phase: "PROPOSALS_MAXITEMS_OFFLINE", pairedDifferenceOnlyAtProposalsMaxItems: isDeepStrictEqual(control, max30), gateOffline: pass ? "PASS" : "FAIL", variants: results }, null, 2));
  return pass;
}

function collectSchemaKeywords(schema) {
  const keywords = new Set();
  const visit = (node) => {
    if (!node || typeof node !== "object") return;
    if (Array.isArray(node)) { for (const child of node) visit(child); return; }
    for (const [key, value] of Object.entries(node)) {
      keywords.add(key);
      if (key === "properties") for (const child of Object.values(value ?? {})) visit(child);
      else if (key === "items") visit(value);
    }
  };
  visit(schema);
  return [...keywords].sort();
}

async function runProposalMaxItemsLiveCall(name) {
  const apiKey = process.env.VERTORIA_NARRATIVE_AI_API_KEY;
  if (!apiKey) throw new Error("VERTORIA_NARRATIVE_AI_API_KEY no está disponible en este proceso dedicado");
  const schema = variants.get(name);
  const lint = inspect(schema);
  const serialized = serializationAudit(schema);
  assert.equal(lint.errors.length, 0);
  assert.equal(serialized.roundTripEqual, true);
  assert.equal(await sdkOffline(schema), true);
  const body = {
    contents: [{ role: "user", parts: [{ text: "Devuelve un objeto JSON válido que cumpla el esquema. Usa una lista proposals vacía." }] }],
    generationConfig: { responseMimeType: "application/json", responseJsonSchema: schema, thinkingConfig: { thinkingLevel: REST_THINKING_LEVEL }, maxOutputTokens: 4096 },
  };
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 60_000);
  let response;
  let payload;
  try {
    response = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${MODEL}:generateContent`, { method: "POST", signal: controller.signal, headers: { "content-type": "application/json", "x-goog-api-key": apiKey }, body: JSON.stringify(body) });
    payload = await response.json().catch(() => ({}));
  } catch (error) {
    console.log(JSON.stringify({ call: name, fields: Object.keys(schema.properties.proposals.items.properties).length, proposalsMaxItems: schema.properties.proposals.maxItems ?? null, bytes: serialized.bytes, http: null, result: "FAIL", safeError: error instanceof Error && error.name === "AbortError" ? "Tiempo de espera agotado" : "Fallo de red" }));
    return { pass: false, http: null };
  } finally {
    clearTimeout(timeout);
  }
  if (!response.ok) {
    const error = payload?.error ?? {};
    const safeError = [error.code, error.status, error.message].filter((value) => value !== undefined).join(" ").replace(/[\u0000-\u001f\u007f]/gu, " ").slice(0, 700) || "El proveedor rechazó la solicitud";
    console.log(JSON.stringify({ call: name, fields: Object.keys(schema.properties.proposals.items.properties).length, proposalsMaxItems: schema.properties.proposals.maxItems ?? null, bytes: serialized.bytes, http: response.status, result: "FAIL", safeError }));
    return { pass: false, http: response.status };
  }
  let parsed;
  try {
    const content = payload?.candidates?.[0]?.content?.parts?.map((part) => part.text).filter((text) => typeof text === "string").join("");
    parsed = JSON.parse(content);
  } catch {
    console.log(JSON.stringify({ call: name, fields: Object.keys(schema.properties.proposals.items.properties).length, proposalsMaxItems: schema.properties.proposals.maxItems ?? null, bytes: serialized.bytes, http: response.status, result: "FAIL", safeError: "La respuesta no contiene JSON válido" }));
    return { pass: false, http: response.status };
  }
  const schemaPass = matchesSchema(parsed, schema);
  console.log(JSON.stringify({ call: name, fields: Object.keys(schema.properties.proposals.items.properties).length, proposalsMaxItems: schema.properties.proposals.maxItems ?? null, bytes: serialized.bytes, http: response.status, result: schemaPass ? "PASS" : "FAIL", jsonParse: "PASS", schemaParse: schemaPass ? "PASS" : "FAIL", safeError: schemaPass ? null : "La respuesta no satisface la variante", usage: payload?.usageMetadata ?? null }));
  return { pass: schemaPass, http: response.status };
}

async function runProposalMaxItemsDiagnostic() {
  if (!await runProposalMaxItemsOffline()) {
    console.log("PROPOSALS_MAXITEMS_LIVE_GATE = BLOCKED_OFFLINE_FAILURE");
    process.exitCode = 2;
    return;
  }
  if (!process.env.VERTORIA_NARRATIVE_AI_API_KEY) {
    console.log("PROPOSALS_MAXITEMS_LIVE_GATE = BLOCKED_SECRET_MISSING");
    process.exitCode = 2;
    return;
  }
  const first = await runProposalMaxItemsLiveCall("BASE10_CONTROL");
  if (!first.pass) {
    console.log("PROPOSALS_MAXITEMS_DIAGNOSTIC = CONTROL_FAILURE; CALLS = 1");
    return;
  }
  const second = await runProposalMaxItemsLiveCall("BASE10_MAX30");
  if (second.pass) {
    const third = await runProposalMaxItemsLiveCall("BASE11_X_MAX30");
    console.log(`PROPOSALS_MAXITEMS_DIAGNOSTIC = ${third.pass ? "11_FIELD_MAX30_NOT_REPRODUCED_STOP_WITHOUT_CHANGE" : "11_FIELD_MAX30_FAILURE_SUPPORTS_ITEM_COMPLEXITY_INTERACTION"}; CALLS = 3`);
    return;
  }
  if (second.http !== 400) {
    console.log("PROPOSALS_MAXITEMS_DIAGNOSTIC = CALL2_NON_400_FAILURE_STOP; CALLS = 2");
    return;
  }
  const third = await runProposalMaxItemsLiveCall("BASE10_MAX10");
  console.log(`PROPOSALS_MAXITEMS_DIAGNOSTIC = ${third.pass ? "MAX10_PASS_VALUE_30_PARTICIPATES" : "MAX10_FAIL_KEYWORD_STRONGLY_CONFIRMED"}; CALLS = 3; CORRECTION_JUSTIFIED = YES`);
}

async function runFullTransportLive() {
  const apiKey = process.env.VERTORIA_NARRATIVE_AI_API_KEY;
  if (!apiKey) throw new Error("VERTORIA_NARRATIVE_AI_API_KEY no está disponible en este proceso dedicado");
  const schema = GEMINI_NARRATIVE_FACT_TRANSPORT_SCHEMA;
  const lint = inspect(schema);
  const serialized = serializationAudit(schema);
  assert.equal(lint.errors.length, 0);
  assert.equal(await sdkOffline(schema), true);
  const provider = new GeminiNarrativeReasoningProvider({ model: MODEL, apiKey, timeoutMs: 60_000, outputTokenBudget: 4096 });
  const context = { contextId: "NFCX_SYNTHETIC_CONTRACT", projectId: "PROJECT_SYNTHETIC", workIds: ["WORK_SYNTHETIC"], source: { sourceId: "SOURCE_SYNTHETIC", displayName: "Synthetic source", activeCanon: true }, blocks: [], entities: [], effectiveMentions: [], supportedPredicates: [] };
  const nativeFetch = globalThis.fetch;
  let status = null;
  let rawPayload;
  globalThis.fetch = async (...args) => {
    const response = await nativeFetch(...args);
    status = response.status;
    rawPayload = await response.clone().json().catch(() => undefined);
    return response;
  };
  let validated;
  let providerError;
  try { validated = await provider.proposeFacts(context); }
  catch (error) { providerError = error instanceof Error ? error.message : "Fallo del provider"; }
  finally { globalThis.fetch = nativeFetch; }
  let raw;
  let jsonParse = "FAIL";
  try {
    const content = rawPayload?.candidates?.[0]?.content?.parts?.map((part) => part.text).filter((text) => typeof text === "string").join("");
    raw = JSON.parse(content);
    jsonParse = "PASS";
  } catch {}
  const geminiSchemaPass = raw !== undefined && matchesSchema(raw, schema);
  let authoritativePass = false;
  try { authoritativePass = raw !== undefined && isDeepStrictEqual(parseProviderNarrativeResponse(raw), validated); } catch {}
  const result = { call: "FULL_VERTORIA_TRANSPORT", transportSchemaBytes: serialized.bytes, http: status, jsonParse, geminiSchema: geminiSchemaPass ? "PASS" : "FAIL", vertoriaAuthoritativeSchema: authoritativePass ? "PASS" : "FAIL", rawProposals: Array.isArray(raw?.proposals) ? raw.proposals.length : null, providerError: providerError ?? null, usage: rawPayload?.usageMetadata ?? null };
  console.log(JSON.stringify(result, null, 2));
  if (status !== 200 || jsonParse !== "PASS" || !geminiSchemaPass || !authoritativePass || !Array.isArray(raw?.proposals) || raw.proposals.length !== 0) process.exitCode = 1;
}

async function runLive(name) {
  if (!variants.has(name)) throw new Error(`Unknown variant: ${name}`);
  const apiKey = process.env.VERTORIA_NARRATIVE_AI_API_KEY;
  if (!apiKey) throw new Error("VERTORIA_NARRATIVE_AI_API_KEY is unavailable in this dedicated process");
  const schema = variants.get(name);
  const lint = inspect(schema);
  const serialized = serializationAudit(schema);
  assert.equal(lint.errors.length, 0, "Refusing live request for an invalid schema variant");
  assert.equal(serialized.roundTripEqual, true);
  assert.equal(await sdkOffline(schema), true, "Refusing live request because offline SDK/REST comparison failed");
  const properties = Object.keys(schema.properties.proposals.items.properties);
  const body = {
    contents: [{ role: "user", parts: [{ text: "Return a valid JSON object matching the supplied schema. Use an empty proposals array if needed." }] }],
    generationConfig: { responseMimeType: "application/json", responseJsonSchema: schema, thinkingConfig: { thinkingLevel: REST_THINKING_LEVEL }, maxOutputTokens: 4096 },
  };
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 60_000);
  let response;
  let payload;
  try {
    response = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${MODEL}:generateContent`, {
      method: "POST", signal: controller.signal,
      headers: { "content-type": "application/json", "x-goog-api-key": apiKey },
      body: JSON.stringify(body),
    });
    payload = await response.json().catch(() => ({}));
  } catch (error) {
    const timedOut = error instanceof Error && error.name === "AbortError";
    console.log(JSON.stringify({ call: name, properties, propertyCount: properties.length, schemaBytes: serialized.bytes, maxDepth: lint.nodes.length ? Math.max(...lint.nodes.map((node) => node.path.split(".").length)) : 0, enumCount: lint.enumNodes.length, http: null, jsonParse: "NOT_RUN", schemaParse: "NOT_RUN", safeError: timedOut ? "Request timed out" : "Network request failed" }));
    return { ok: false };
  } finally {
    clearTimeout(timeout);
  }
  const requestId = response.headers.get("x-request-id") ?? response.headers.get("x-goog-request-id") ?? response.headers.get("x-goog-trace-id");
  if (!response.ok) {
    const err = payload?.error ?? {};
    const msg = [err.code, err.status, err.message].filter((item) => item !== undefined).join(" ").replace(/[\u0000-\u001f\u007f]/gu, " ").slice(0, 700);
    console.log(JSON.stringify({ call: name, properties, propertyCount: properties.length, schemaBytes: serialized.bytes, maxDepth: lint.nodes.length ? Math.max(...lint.nodes.map((node) => node.path.split(".").length)) : 0, enumCount: lint.enumNodes.length, http: response.status, requestId, jsonParse: "NOT_RUN", schemaParse: "NOT_RUN", safeError: msg || "Provider rejected request" }));
    return { ok: false };
  }
  let content;
  try {
    content = payload?.candidates?.[0]?.content?.parts?.map((part) => part.text).filter((text) => typeof text === "string").join("");
    const parsed = JSON.parse(content);
    if (!matchesSchema(parsed, schema)) throw new Error("response did not match the JSON Schema variant");
  } catch {
    console.log(JSON.stringify({ call: name, properties, propertyCount: properties.length, schemaBytes: serialized.bytes, maxDepth: 0, enumCount: lint.enumNodes.length, http: response.status, requestId, jsonParse: "FAIL", schemaParse: "UNKNOWN", safeError: "Response content was not valid JSON" }));
    return { ok: false };
  }
  console.log(JSON.stringify({ call: name, properties, propertyCount: properties.length, schemaBytes: serialized.bytes, maxDepth: lint.nodes.length ? Math.max(...lint.nodes.map((node) => node.path.split(".").length)) : 0, enumCount: lint.enumNodes.length, http: response.status, requestId, jsonParse: "PASS", schemaParse: "PASS", safeError: null, usage: payload?.usageMetadata ?? null }));
  return { ok: true };
}

if (process.argv[2] === "--offline") await runOffline();
else if (process.argv[2] === "--live") {
  const result = await runLive(process.argv[3]);
  if (!result.ok) process.exitCode = 1;
}
else if (process.argv[2] === "--evidence-offline") await runEvidenceOffline();
else if (process.argv[2] === "--evidence-live") {
  const offlinePass = await runEvidenceOffline(false);
  if (!offlinePass) process.exitCode = 2;
  else {
    const result = await runEvidenceLive(process.argv[3]);
    if (!result.pass) process.exitCode = 1;
  }
}
else if (process.argv[2] === "--field-offline") await runFieldOffline();
else if (process.argv[2] === "--field-live") {
  const offlinePass = await runFieldOffline(false);
  if (!offlinePass) process.exitCode = 2;
  else {
    const result = await runFieldLive(process.argv[3]);
    if (!result.pass) process.exitCode = 1;
  }
}
else if (process.argv[2] === "--maxitems-offline") await runMaxItemsOffline();
else if (process.argv[2] === "--maxitems-diagnostic") await runMaxItemsDiagnostic();
else if (process.argv[2] === "--proposal-maxitems-offline") await runProposalMaxItemsOffline();
else if (process.argv[2] === "--proposal-maxitems-diagnostic") await runProposalMaxItemsDiagnostic();
else if (process.argv[2] === "--full-transport-live") await runFullTransportLive();
else {
  console.error("Uso: node scripts/gemini-schema-delta-diagnosis.mjs --offline | --live <variante> | --evidence-offline | --evidence-live <variante> | --field-offline | --field-live <variante> | --proposal-maxitems-offline | --proposal-maxitems-diagnostic | --full-transport-live");
  process.exitCode = 2;
}

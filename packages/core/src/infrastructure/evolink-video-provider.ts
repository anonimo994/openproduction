import { createHash } from "node:crypto";
import { lookup } from "node:dns/promises";
import type { VideoGenerationRequest, VideoGenerationSubmission, VideoProvider } from "../application/video-generation.js";
import { getEvoLinkVideoModel, type EvoLinkVideoModel } from "../domain/evolink-video.js";

export type EvoLinkReference = { assetId: string; fileName: string; mimeType: string; kind: "image" | "video" | "audio"; bytes: Uint8Array };
export type EvoLinkGenerationInput = {
  prompt: string;
  duration?: number;
  quality?: string;
  aspect_ratio?: string;
  generate_audio?: boolean;
  referenceInputs: EvoLinkReference[];
};
export type EvoLinkEstimate = {
  estimateId: string;
  modelId: string;
  estimatedCostUsd: number;
  currency: "USD";
  priceUnit: string;
  pricingVersion: string;
  freshUntil: string;
  pricingScope: "public_default";
  finalSettlementMayDiffer: true;
  warning: string;
};
export type EvoLinkTask = { externalJobId: string; status: "QUEUED" | "RUNNING" | "SUCCEEDED" | "FAILED"; resultUrl?: string; error?: string; usage?: unknown };

const API_BASE = "https://api.evolink.ai";
const FILES_BASE = "https://files-api.evolink.ai";
const estimateMaxAgeMs = 5 * 60_000;

/** REST adapter kept server-side. It never retries submissions or forwards the API key to result URLs. */
export class EvoLinkVideoProvider implements VideoProvider {
  readonly providerId = "evolink";
  readonly modelId = "evolink-catalog";
  constructor(private readonly options: { apiKey?: string; fetcher?: typeof fetch; apiBase?: string; filesBase?: string } = {}) {}

  async estimate(model: EvoLinkVideoModel, input: Omit<EvoLinkGenerationInput, "referenceInputs"> & { referenceInputs?: EvoLinkReference[]; inputSeconds?: number }): Promise<EvoLinkEstimate> {
    const url = new URL("/v1/catalog/pricing-rules", this.options.apiBase ?? API_BASE);
    url.searchParams.set("model_id", model.id);
    const response = await this.fetcher()(url, { signal: AbortSignal.timeout(15_000), headers: { accept: "application/json" } });
    const payload = await readJson(response);
    if (!response.ok) throw providerError(response.status, payload);
    const root = record(payload);
    const rules = Array.isArray(root.models) ? root.models : [];
    const entry = rules.map(record).find((item) => item.model_id === model.id);
    const components = entry && Array.isArray(entry.components) ? entry.components.map(record) : [];
    const component = components.find((item) => record(item.rate).usd !== undefined && (item.quantity_rule || typeof item.billing_rule === "string"));
    const meta = record(root.meta);
    if (!entry || !component || typeof meta.pricing_version !== "string" || typeof meta.fresh_until !== "string") {
      throw new EvoLinkProviderError("VIDEO_COST_UNAVAILABLE", 503, "EvoLink no publicó una regla de costo utilizable para este modelo.");
    }
    const freshUntilMs = Date.parse(meta.fresh_until);
    if (!Number.isFinite(freshUntilMs) || freshUntilMs <= Date.now()) throw new EvoLinkProviderError("VIDEO_COST_UNAVAILABLE", 503, "Las reglas públicas de costo de EvoLink vencieron; no se usará una tarifa antigua.");
    const parameters = Array.isArray(entry.parameters) ? entry.parameters.map(record) : [];
    const supplied: Record<string, unknown> = Object.fromEntries(parameters.map((parameter) => [String(parameter.name), parameter.default]));
    supplied.input_seconds = input.inputSeconds ?? 0;
    supplied.content_filter ??= true;
    supplied.generate_audio ??= input.generate_audio ?? true;
    supplied.video_count ??= 1;
    supplied.n ??= 1;
    if (input.duration !== undefined) { supplied.duration_seconds = input.duration; supplied.output_seconds = input.duration; supplied.duration = input.duration; }
    if (input.quality !== undefined) supplied.quality = input.quality;
    if (input.generate_audio !== undefined) supplied.generate_audio = input.generate_audio;
    for (const parameter of parameters) {
      const key = String(parameter.name);
      if (key === "duration_seconds" || key === "output_seconds" || key === "duration") {
        const value = input.duration;
        if (typeof value !== "number" || !Number.isFinite(value) || (typeof parameter.minimum === "string" && value < Number(parameter.minimum)) || (typeof parameter.maximum === "string" && value > Number(parameter.maximum))) {
          throw new EvoLinkProviderError("VIDEO_COST_UNAVAILABLE", 422, "La duración solicitada no permite una estimación completa con las reglas vigentes.");
        }
      }
      if (key === "quality" && input.quality && Array.isArray(parameter.values) && !parameter.values.includes(input.quality)) {
        throw new EvoLinkProviderError("VIDEO_PARAMETER_INVALID", 422, "La resolución no está permitida por la regla de costo vigente.");
      }
    }
    let quantity: number;
    if (component.quantity_rule) {
      quantity = evaluate(record(component.quantity_rule), supplied);
    } else if (component.unit === "output_second") {
      if (typeof input.duration !== "number" || !Number.isFinite(input.duration)) throw new EvoLinkProviderError("VIDEO_COST_UNAVAILABLE", 422, "Falta una duración válida para estimar el costo por segundo de salida.");
      quantity = input.duration;
    } else if (component.unit === "input_plus_output_second") {
      const hasVideoReference = input.referenceInputs?.some((reference) => reference.kind === "video") ?? false;
      if (hasVideoReference && input.inputSeconds === undefined) throw new EvoLinkProviderError("VIDEO_COST_UNAVAILABLE", 422, "Falta medir los segundos de video de referencia para estimar el costo.");
      if (typeof input.duration !== "number" || !Number.isFinite(input.duration)) throw new EvoLinkProviderError("VIDEO_COST_UNAVAILABLE", 422, "Falta una duración válida para estimar el costo por segundo.");
      quantity = input.duration + (input.inputSeconds ?? 0);
    } else {
      throw new EvoLinkProviderError("VIDEO_COST_UNAVAILABLE", 503, "La unidad de cobro publicada no permite calcular una estimación segura.");
    }
    const unitUsd = Number(record(component.rate).usd);
    const minimumUsd = Number(record(component.minimum_charge).usd ?? 0);
    if (!Number.isFinite(quantity) || !Number.isFinite(unitUsd) || unitUsd <= 0) {
      throw new EvoLinkProviderError("VIDEO_COST_UNAVAILABLE", 503, "Las reglas de costo de EvoLink no se pudieron evaluar por completo.");
    }
    const estimatedCostUsd = Math.round(Math.max(quantity * unitUsd, minimumUsd) * 1_000_000) / 1_000_000;
    const estimateId = createHash("sha256").update(JSON.stringify({ model: model.id, duration: input.duration, quality: input.quality, aspect: input.aspect_ratio, audio: input.generate_audio, pricingVersion: meta.pricing_version, freshUntil: meta.fresh_until })).digest("hex");
    return { estimateId, modelId: model.id, estimatedCostUsd, currency: "USD", priceUnit: String(component.unit ?? model.rateUnit), pricingVersion: meta.pricing_version, freshUntil: meta.fresh_until, pricingScope: "public_default", finalSettlementMayDiffer: true, warning: "Estimación pública de las reglas vigentes; el precio de cuenta, la ruta y la liquidación final pueden diferir. No es un límite máximo de gasto." };
  }

  async create(model: EvoLinkVideoModel, input: EvoLinkGenerationInput): Promise<EvoLinkTask> {
    if (!model.submitReady) throw new EvoLinkProviderError("VIDEO_MODEL_NOT_IMPLEMENTED", 409, "Este modelo está disponible para consulta, pero su ruta de envío no está habilitada en V0.1.");
    const apiKey = this.requireKey();
    validateModelInput(model, input);
    const uploaded: Partial<Record<"image_urls" | "video_urls" | "audio_urls", string[]>> = {};
    for (const kind of ["image", "video", "audio"] as const) {
      const files = input.referenceInputs.filter((item) => item.kind === kind);
      if (!files.length) continue;
      const key = kind === "image" ? "image_urls" : kind === "video" ? "video_urls" : "audio_urls";
      uploaded[key] = [];
      for (const file of files) uploaded[key]!.push(await this.upload(apiKey, file));
    }
    const body: Record<string, unknown> = { model: model.id, prompt: input.prompt, ...uploaded };
    if (input.duration !== undefined) body.duration = input.duration;
    if (input.quality !== undefined) body.quality = input.quality;
    if (input.aspect_ratio !== undefined) body.aspect_ratio = input.aspect_ratio;
    if (model.generationAudioParameter === "generate_audio" && input.generate_audio !== undefined) body.generate_audio = input.generate_audio;
    let response: Response;
    try {
      response = await this.fetcher()(new URL("/v1/videos/generations", this.options.apiBase ?? API_BASE), {
        method: "POST", headers: { authorization: `Bearer ${apiKey}`, "content-type": "application/json", accept: "application/json" },
        body: JSON.stringify(body), signal: AbortSignal.timeout(30_000),
      });
    } catch {
      throw new EvoLinkProviderError("VIDEO_SUBMISSION_UNKNOWN", 504, "Se perdió la conexión durante el envío. La tarea podría existir; no se reenvió para evitar un doble cobro.");
    }
    const payload = await readJson(response);
    if (!response.ok) throw providerError(response.status, payload);
    const result = record(payload);
    if (typeof result.id !== "string" || !["pending", "processing", "completed", "failed"].includes(String(result.status))) {
      throw new EvoLinkProviderError("VIDEO_SUBMISSION_UNKNOWN", 502, "EvoLink respondió con una confirmación incompleta. La tarea podría existir; no se reenvió.");
    }
    return taskFrom(result);
  }

  async createGeneration(request: VideoGenerationRequest): Promise<VideoGenerationSubmission> {
    const modelId = request.modelId;
    if (!modelId) throw new EvoLinkProviderError("VIDEO_MODEL_REQUIRED", 422, "Selecciona un modelo EvoLink antes de preparar la generación.");
    const model = getEvoLinkVideoModel(modelId);
    if (!model) throw new EvoLinkProviderError("VIDEO_MODEL_UNAVAILABLE", 404, "El modelo no está disponible en el catálogo verificado de Vertoria.");
    const parameters = request.parameters ?? {};
    const task = await this.create(model, {
      prompt: request.shot.prompt,
      ...(typeof parameters.duration === "number" ? { duration: parameters.duration } : {}),
      ...(typeof parameters.quality === "string" ? { quality: parameters.quality } : {}),
      ...(typeof parameters.aspectRatio === "string" ? { aspect_ratio: parameters.aspectRatio } : {}),
      ...(typeof parameters.generateAudio === "boolean" ? { generate_audio: parameters.generateAudio } : {}),
      referenceInputs: request.referenceInputs ?? [],
    });
    return { jobId: request.jobId, status: task.status, externalJobId: task.externalJobId, ...(task.resultUrl ? { resultUrl: task.resultUrl } : {}), ...(task.error ? { error: task.error } : {}), ...(task.usage === undefined ? {} : { usage: task.usage }) };
  }

  async status(externalJobId: string): Promise<EvoLinkTask> {
    const apiKey = this.requireKey();
    if (!/^task-[A-Za-z0-9_-]{4,200}$/.test(externalJobId)) throw new EvoLinkProviderError("VIDEO_JOB_ID_INVALID", 400, "El identificador externo de tarea no es válido.");
    const response = await this.fetcher()(new URL(`/v1/tasks/${encodeURIComponent(externalJobId)}`, this.options.apiBase ?? API_BASE), {
      headers: { authorization: `Bearer ${apiKey}`, accept: "application/json" }, signal: AbortSignal.timeout(15_000),
    });
    const payload = await readJson(response);
    if (!response.ok) throw providerError(response.status, payload);
    return taskFrom(record(payload));
  }

  async getGenerationStatus(externalJobId: string): Promise<VideoGenerationSubmission> {
    const task = await this.status(externalJobId);
    return { jobId: externalJobId, externalJobId: task.externalJobId, status: task.status, ...(task.resultUrl ? { resultUrl: task.resultUrl } : {}), ...(task.error ? { error: task.error } : {}), ...(task.usage === undefined ? {} : { usage: task.usage }) };
  }

  async retrieveResult(resultUrl: string): Promise<Uint8Array> {
    return this.download(resultUrl);
  }

  async download(resultUrl: string): Promise<Uint8Array> {
    const url = await assertPublicHttpsUrl(resultUrl);
    const response = await this.fetcher()(url, { redirect: "follow", signal: AbortSignal.timeout(120_000) });
    if (!response.ok) throw new EvoLinkProviderError("VIDEO_RESULT_DOWNLOAD_FAILED", 502, `No fue posible descargar el video final del proveedor (HTTP ${response.status}).`);
    const contentType = response.headers.get("content-type")?.split(";")[0]?.toLowerCase().trim();
    if (contentType && contentType !== "video/mp4" && contentType !== "application/octet-stream" && contentType !== "binary/octet-stream") {
      throw new EvoLinkProviderError("VIDEO_RESULT_INVALID", 415, "El proveedor no devolvió un archivo MP4.");
    }
    const declared = Number(response.headers.get("content-length"));
    if (Number.isFinite(declared) && declared > 250 * 1024 * 1024) throw new EvoLinkProviderError("VIDEO_RESULT_TOO_LARGE", 413, "El MP4 supera el límite local de almacenamiento.");
    const bytes = new Uint8Array(await response.arrayBuffer());
    if (bytes.length > 250 * 1024 * 1024 || bytes.length < 12 || String.fromCharCode(...bytes.slice(4, 8)) !== "ftyp") throw new EvoLinkProviderError("VIDEO_RESULT_INVALID", 415, "El resultado no es un contenedor MP4 válido o supera el límite local.");
    return bytes;
  }

  private async upload(apiKey: string, file: EvoLinkReference): Promise<string> {
    if (file.bytes.byteLength === 0 || file.bytes.byteLength > maxBytes(file.kind) || !validSignature(file.kind, file.bytes)) {
      throw new EvoLinkProviderError("VIDEO_REFERENCE_INVALID", 422, "Una referencia local no pasa las comprobaciones de tipo, firma o tamaño.");
    }
    const form = new FormData();
    const uploadBuffer = Uint8Array.from(file.bytes).buffer;
    form.append("file", new Blob([uploadBuffer], { type: file.mimeType }), safeFileName(file.fileName));
    const response = await this.fetcher()(new URL("/api/v1/files/upload/stream", this.options.filesBase ?? FILES_BASE), {
      method: "POST", headers: { authorization: `Bearer ${apiKey}`, accept: "application/json" }, body: form, signal: AbortSignal.timeout(60_000),
    });
    const payload = await readJson(response);
    if (!response.ok) throw providerError(response.status, payload);
    const data = record(payload);
    const url = typeof data.file_url === "string" ? data.file_url : typeof record(data.data).file_url === "string" ? String(record(data.data).file_url) : "";
    if (!url) throw new EvoLinkProviderError("VIDEO_UPLOAD_RESPONSE_INVALID", 502, "EvoLink no devolvió una URL de referencia válida.");
    await assertPublicHttpsUrl(url);
    return url;
  }

  private requireKey(): string {
    const key = this.options.apiKey?.trim();
    if (!key) throw new EvoLinkProviderError("CREDENCIAL_RUNTIME_PENDIENTE", 503, "Falta EVOLINK_API_KEY en el runtime local del servidor.");
    return key;
  }

  private fetcher(): typeof fetch { return this.options.fetcher ?? fetch; }
}

export class EvoLinkProviderError extends Error {
  constructor(readonly code: string, readonly status: number, message: string) { super(message); }
}

function validateModelInput(model: EvoLinkVideoModel, input: EvoLinkGenerationInput) {
  if (!input.prompt.trim() || input.prompt.length > 10_000) throw new EvoLinkProviderError("VIDEO_PROMPT_INVALID", 422, "El prompt está vacío o supera el límite admitido.");
  if (input.duration !== undefined && (!Number.isInteger(input.duration) || input.duration < model.duration.min || input.duration > model.duration.max || (model.duration.values && !model.duration.values.includes(input.duration)))) throw new EvoLinkProviderError("VIDEO_DURATION_INVALID", 422, "La duración no está permitida por el modelo seleccionado.");
  if (input.quality && !model.resolutions.includes(input.quality)) throw new EvoLinkProviderError("VIDEO_QUALITY_INVALID", 422, "La resolución no está permitida por el modelo seleccionado.");
  if (input.aspect_ratio && !model.aspectRatios.includes(input.aspect_ratio)) throw new EvoLinkProviderError("VIDEO_ASPECT_RATIO_INVALID", 422, "La proporción no está permitida por el modelo seleccionado.");
  const counts = { image: 0, video: 0, audio: 0 };
  let totalBytes = 0;
  for (const reference of input.referenceInputs) { counts[reference.kind]++; totalBytes += reference.bytes.byteLength; }
  if (totalBytes > 64 * 1024 * 1024) throw new EvoLinkProviderError("VIDEO_REFERENCE_LIMIT", 413, "El tamaño conjunto de las referencias supera 64 MB.");
  if (counts.image > model.maxImages || counts.video > model.maxVideos || counts.audio > model.maxAudios) throw new EvoLinkProviderError("VIDEO_REFERENCE_LIMIT", 422, "El número de referencias supera el límite del modelo.");
  if (model.mode === "IMAGE_TO_VIDEO" && counts.image < 1) throw new EvoLinkProviderError("VIDEO_IMAGE_REQUIRED", 422, "El modelo requiere al menos una imagen de referencia.");
  if (model.mode === "REFERENCE_TO_VIDEO" && counts.image + counts.video + counts.audio < 1) throw new EvoLinkProviderError("VIDEO_REFERENCE_REQUIRED", 422, "El modelo requiere al menos una referencia.");
  if (counts.audio > 0 && counts.image + counts.video === 0) throw new EvoLinkProviderError("VIDEO_AUDIO_REFERENCE_REQUIRES_VISUAL", 422, "La referencia de audio requiere también una imagen o un video.");
  const allowed = new Set(model.mode === "IMAGE_TO_VIDEO" ? ["image"] : model.mode === "TEXT_TO_VIDEO" ? [] : ["image", "video", "audio"]);
  if (input.referenceInputs.some((item) => !allowed.has(item.kind))) throw new EvoLinkProviderError("VIDEO_REFERENCE_UNSUPPORTED", 422, "El modelo seleccionado no admite ese tipo de referencia.");
}

function taskFrom(payload: Record<string, unknown>): EvoLinkTask {
  const statuses: Record<string, EvoLinkTask["status"]> = { pending: "QUEUED", processing: "RUNNING", completed: "SUCCEEDED", failed: "FAILED" };
  const error = record(payload.error);
  const results = Array.isArray(payload.results) ? payload.results : [];
  const output = record(payload.output);
  const resultUrl = typeof results[0] === "string" ? results[0]
    : typeof payload.result_url === "string" ? payload.result_url
    : typeof payload.video_url === "string" ? payload.video_url
    : typeof output.video_url === "string" ? output.video_url
    : typeof output.url === "string" ? output.url
    : undefined;
  return {
    externalJobId: String(payload.id ?? ""), status: statuses[String(payload.status)] ?? "FAILED",
    ...(resultUrl ? { resultUrl } : {}),
    ...(typeof error.message === "string" ? { error: safeProviderText(error.message) } : {}),
    ...(payload.usage === undefined ? {} : { usage: payload.usage }),
  };
}

function evaluate(expression: Record<string, unknown>, vars: Record<string, unknown>): number {
  const op = String(expression.op ?? "");
  const args = Array.isArray(expression.args) ? expression.args as Record<string, unknown>[] : [];
  const value = (item: Record<string, unknown>): unknown => evaluateAny(item, vars);
  switch (op) {
    case "constant": return Number(expression.value);
    case "variable": { const result = vars[String(expression.name)]; const n = Number(result); if (!Number.isFinite(n)) throw new Error("Unknown pricing variable"); return n; }
    case "add": return args.reduce((sum, item) => sum + Number(value(item)), 0);
    case "multiply": return args.reduce((product, item) => product * Number(value(item)), 1);
    case "divide": { const divisor = Number(value(args[1]!)); if (!divisor) throw new Error("Invalid pricing division"); return Number(value(args[0]!)) / divisor; }
    case "ceil": return Math.ceil(Number(value(args[0]!)));
    case "max": return Math.max(...args.map((item) => Number(value(item))));
    case "min": return Math.min(...args.map((item) => Number(value(item))));
    case "clamp": return Math.max(Number(value(args[1]!)), Math.min(Number(value(args[2]!)), Number(value(args[0]!))));
    case "gt": return Number(value(args[0]!)) > Number(value(args[1]!)) ? 1 : 0;
    case "eq": return value(args[0]!) === value(args[1]!) ? 1 : 0;
    case "if": return Number(value(args[0]!)) !== 0 ? Number(value(args[1]!)) : Number(value(args[2]!));
    case "lookup": { const key = String(value(record(expression.key))); const map = record(expression.values); const n = Number(map[key]); if (!Number.isFinite(n)) throw new Error("Missing pricing lookup"); return n; }
    default: throw new Error("Unsupported pricing operation");
  }
}
function evaluateAny(expression: Record<string, unknown>, vars: Record<string, unknown>): unknown {
  const op = String(expression.op ?? "");
  if (op === "variable") return vars[String(expression.name)];
  if (op === "constant") return expression.value;
  if (op === "lookup") { const key = String(evaluateAny(record(expression.key), vars)); return record(expression.values)[key]; }
  if (op === "eq") { const args = expression.args as Record<string, unknown>[]; return evaluateAny(args[0]!, vars) === evaluateAny(args[1]!, vars); }
  if (op === "gt") { const args = expression.args as Record<string, unknown>[]; return Number(evaluateAny(args[0]!, vars)) > Number(evaluateAny(args[1]!, vars)); }
  if (op === "if") { const args = expression.args as Record<string, unknown>[]; return evaluateAny(args[0]!, vars) ? evaluateAny(args[1]!, vars) : evaluateAny(args[2]!, vars); }
  return evaluate(expression, vars);
}
async function readJson(response: Response): Promise<unknown> { try { return await response.json(); } catch { return {}; } }
function providerError(status: number, payload: unknown): EvoLinkProviderError {
  const root = record(payload); const error = record(root.error);
  const code = typeof error.code === "string" ? error.code.toUpperCase().replace(/[^A-Z0-9_]/g, "").slice(0, 80) : `EVOLINK_HTTP_${status}`;
  const message = safeProviderText(typeof error.message === "string" ? error.message : "La solicitud al proveedor no se completó.");
  return new EvoLinkProviderError(code, status, message);
}
function safeProviderText(text: string): string { return text.replace(/(?:Bearer\s+)[A-Za-z0-9._~+/-]+=*/gi, "Bearer [REDACTED]").replace(/https?:\/\/\S+/gi, "[URL externa]").slice(0, 500); }
function record(value: unknown): Record<string, any> { return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, any> : {}; }
function safeFileName(value: string): string { const name = value.replace(/[\\/\0]/g, "_").replace(/[^\w .-]/g, "_").trim().slice(-100); return name || "reference.bin"; }
function maxBytes(kind: EvoLinkReference["kind"]): number { return kind === "image" ? 30*1024*1024 : kind === "audio" ? 15*1024*1024 : 50*1024*1024; }
function validSignature(kind: EvoLinkReference["kind"], bytes: Uint8Array): boolean {
  const head = String.fromCharCode(...bytes.slice(0, 16));
  if (kind === "image") return (bytes[0]===0x89&&head.slice(1,4)==="PNG") || (bytes[0]===0xff&&bytes[1]===0xd8&&bytes[2]===0xff) || (head.slice(0,4)==="RIFF"&&head.slice(8,12)==="WEBP");
  if (kind === "video") return head.slice(4,8)==="ftyp";
  return (head.slice(0,4)==="RIFF"&&head.slice(8,12)==="WAVE") || head.slice(0,3)==="ID3" || (bytes[0]===0xff&&(bytes[1]!&0xe0)===0xe0) || head.slice(0,4)==="OggS" || head.slice(4,8)==="ftyp";
}
async function assertPublicHttpsUrl(value: string): Promise<URL> {
  let url: URL;
  try { url = new URL(value); } catch { throw new EvoLinkProviderError("VIDEO_EXTERNAL_URL_INVALID", 502, "El proveedor devolvió una URL no válida."); }
  if (url.protocol !== "https:" || url.username || url.password || url.port || isPrivateHost(url.hostname)) throw new EvoLinkProviderError("VIDEO_EXTERNAL_URL_INVALID", 502, "El proveedor devolvió una URL que no supera la validación HTTPS pública.");
  const addresses = await lookup(url.hostname, { all: true }).catch(() => []);
  if (!addresses.length || addresses.some((entry) => isPrivateHost(entry.address))) throw new EvoLinkProviderError("VIDEO_EXTERNAL_URL_INVALID", 502, "El host de medios no resolvió a una dirección pública segura.");
  return url;
}
function isPrivateHost(host: string): boolean {
  const value = host.toLowerCase().replace(/^\[|\]$/g, "");
  if (value === "localhost" || value.endsWith(".localhost") || value.endsWith(".local")) return true;
  if (value.includes(":")) return value === "::" || value === "::1" || value.startsWith("fc") || value.startsWith("fd") || value.startsWith("fe80:");
  const nums = value.split(".").map(Number);
  if (nums.length !== 4 || nums.some((part) => !Number.isInteger(part) || part < 0 || part > 255)) return false;
  const [a,b] = nums;
  return a===0 || a===10 || a===127 || (a===169&&b===254) || (a===172&&b!>=16&&b!<=31) || (a===192&&b===168) || a!>=224;
}

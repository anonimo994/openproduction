import { createHash, randomUUID } from "node:crypto";
import path from "node:path";
import { getEvoLinkVideoModel, type EvoLinkVideoModel } from "../../../packages/core/src/domain/evolink-video.js";
import { ManualVideoShotSchema, VideoGenerationJobSchema, type ManualVideoShot, type VideoGenerationJob } from "../../../packages/core/src/domain/video-generation.js";
import { toRelativeProjectPath, type ProjectSnapshot, type RelativeProjectPath } from "../../../packages/core/src/domain/model.js";
import type { WritableProjectStorage } from "../../../packages/core/src/application/ports/project-storage.js";
import { EvoLinkProviderError, EvoLinkVideoProvider, type EvoLinkEstimate, type EvoLinkGenerationInput, type EvoLinkReference } from "../../../packages/core/src/infrastructure/evolink-video-provider.js";

const shotsRoot = toRelativeProjectPath(".studio/video-generation/shots");
const jobsRoot = toRelativeProjectPath(".studio/video-generation/jobs");
const resultsRoot = toRelativeProjectPath(".studio/video-generation/results");
export type RealVideoParameters = { duration: number; quality: string; aspectRatio: string; generateAudio: boolean };
export type ReferenceFileChoice = { assetId: string; path: string; sha256: string };
type RecoveredReferenceResolver = (assetId: string, relativePath: string, sha256: string) => Promise<boolean>;

export class EvoLinkVideoGeneration {
  constructor(private readonly mode: "READ_ONLY" | "READ_WRITE", private readonly storage: WritableProjectStorage, private readonly snapshot: ProjectSnapshot, private readonly provider: EvoLinkVideoProvider, private readonly isVerifiedRecoveredFile?: RecoveredReferenceResolver) {}

  async estimate(shotId: string, modelId: string, parameters: RealVideoParameters, referenceAssetIds: string[], referenceFiles: ReferenceFileChoice[] = []): Promise<{ shot: ManualVideoShot; estimate: EvoLinkEstimate; referenceKinds: string[] }> {
    const model = getEvoLinkVideoModel(modelId);
    if (!model) throw new EvoLinkProviderError("VIDEO_MODEL_UNAVAILABLE", 404, "El modelo no está disponible en el catálogo verificado de Vertoria.");
    const shot = await this.readShot(shotId);
    const references = await this.resolveReferences(referenceAssetIds.length ? referenceAssetIds : model.mode === "TEXT_TO_VIDEO" ? [] : [shot.referenceAssetId], model.mode === "TEXT_TO_VIDEO", referenceFiles);
    this.assertModelCompatibility(model, references);
    const input = this.generationInput(shot, parameters, references);
    const videoRefs = references.filter((item) => item.kind === "video");
    if (videoRefs.length) throw new EvoLinkProviderError("VIDEO_COST_UNAVAILABLE", 422, "No se puede cotizar con precisión hasta medir la duración total de los videos de referencia.");
    const estimate = await this.provider.estimate(model, {
      prompt: input.prompt, duration: parameters.duration, quality: parameters.quality, aspect_ratio: parameters.aspectRatio,
      generate_audio: parameters.generateAudio, referenceInputs: references,
    });
    return { shot, estimate, referenceKinds: references.map((item) => item.kind) };
  }

  /** Read-only V3 preflight: resolves current project references, but never creates a shot or a submit-capable quote. */
  async estimateDraft(prompt: string, modelId: string, parameters: RealVideoParameters, referenceAssetIds: string[], referenceFiles: ReferenceFileChoice[] = []): Promise<{ estimate: EvoLinkEstimate; referenceKinds: string[] }> {
    const model = getEvoLinkVideoModel(modelId);
    if (!model || !model.submitReady) throw new EvoLinkProviderError("VIDEO_MODEL_UNAVAILABLE", 404, "El modelo no tiene una ruta de envío habilitada en el catálogo verificado.");
    const ids = [...new Set(referenceAssetIds)];
    if (ids.length !== referenceAssetIds.length) throw new EvoLinkProviderError("VIDEO_REFERENCE_INVALID", 422, "No repitas referencias en el preflight.");
    for (const assetId of ids) {
      const asset = this.snapshot.assets.find((entry) => entry.assetId === assetId);
      if (!asset) throw new EvoLinkProviderError("VIDEO_REFERENCE_NOT_FOUND", 404, "Una referencia no pertenece al registro de assets de este proyecto.");
    }
    const references = await this.resolveReferences(ids, model.mode === "TEXT_TO_VIDEO", referenceFiles);
    this.assertModelCompatibility(model, references);
    if (references.some((reference) => reference.kind === "video")) throw new EvoLinkProviderError("VIDEO_COST_UNAVAILABLE", 422, "No se puede estimar sin medir la duración total de los videos de referencia.");
    const estimate = await this.provider.estimate(model, {
      prompt, duration: parameters.duration, quality: parameters.quality, aspect_ratio: parameters.aspectRatio,
      generate_audio: parameters.generateAudio, referenceInputs: references,
    });
    return { estimate, referenceKinds: references.map((item) => item.kind) };
  }

  async submit(shotId: string, modelId: string, parameters: RealVideoParameters, referenceAssetIds: string[], estimate: EvoLinkEstimate, referenceFiles: ReferenceFileChoice[] = []): Promise<VideoGenerationJob> {
    if (this.mode !== "READ_WRITE") throw new EvoLinkProviderError("READ_ONLY", 403, "El proyecto está abierto en modo solo lectura.");
    const model = getEvoLinkVideoModel(modelId);
    if (!model) throw new EvoLinkProviderError("VIDEO_MODEL_UNAVAILABLE", 404, "El modelo no está disponible en el catálogo verificado de Vertoria.");
    const shot = await this.readShot(shotId);
    const references = await this.resolveReferences(referenceAssetIds.length ? referenceAssetIds : model.mode === "TEXT_TO_VIDEO" ? [] : [shot.referenceAssetId], model.mode === "TEXT_TO_VIDEO", referenceFiles);
    this.assertModelCompatibility(model, references);
    const input = this.generationInput(shot, parameters, references);
    const jobId = randomUUID();
    const now = new Date().toISOString();
    const initial = VideoGenerationJobSchema.parse({
      jobId, shotId, providerId: "evolink", modelId, prompt: shot.prompt,
      referenceAssetIds: references.map((reference) => reference.assetId),
      referenceFiles: references.map((reference) => ({ assetId: reference.assetId, path: reference.sourcePath, sha256: reference.sha256, provenance: reference.provenance })),
      aspectRatio: input.aspect_ratio ?? "adaptive",
      durationSeconds: input.duration ?? null, status: "SUBMISSION_UNKNOWN", createdAt: now, updatedAt: now,
      executionKind: "REAL", parameters: { ...parameters }, estimatedCostUsd: estimate.estimatedCostUsd, currency: estimate.currency,
      pricingVersion: estimate.pricingVersion, priceScope: estimate.pricingScope,
    });
    const jobPath = toRelativeProjectPath(`${jobsRoot}/${jobId}.json`);
    // Persist a conservative non-retryable intent before the external submission.
    await this.storage.writeTextAtomic(jobPath, `${JSON.stringify(initial, null, 2)}\n`);
    try {
      const task = await this.provider.createGeneration({ projectId: this.snapshot.metadata.projectId ?? "", shot, jobId,
        modelId, parameters: { ...parameters }, referenceInputs: input.referenceInputs });
      let job: VideoGenerationJob;
      if (task.status === "SUCCEEDED") {
        job = await this.processSuccessfulTask(initial, task.externalJobId, task.resultUrl, task.usage);
      } else {
        job = VideoGenerationJobSchema.parse({
          ...initial,
          externalJobId: task.externalJobId,
          status: task.status,
          ...(task.resultUrl ? { resultUrl: task.resultUrl } : {}),
          updatedAt: new Date().toISOString(),
          ...(task.error ? { error: task.error } : {}),
          ...(task.usage === undefined ? {} : { providerUsage: task.usage }),
        });
      }
      await this.save(jobPath, job);
      return job;
    } catch (error) {
      if (error instanceof EvoLinkProviderError && error.code === "VIDEO_SUBMISSION_UNKNOWN") {
        const unknown = VideoGenerationJobSchema.parse({ ...initial, error: error.message, updatedAt: new Date().toISOString() });
        await this.save(jobPath, unknown);
        return unknown;
      }
      const failed = VideoGenerationJobSchema.parse({ ...initial, status: "FAILED", error: safeError(error), updatedAt: new Date().toISOString() });
      await this.save(jobPath, failed);
      throw error;
    }
  }

  async refresh(job: VideoGenerationJob): Promise<VideoGenerationJob> {
    if (job.executionKind !== "REAL" || !job.externalJobId || ["SUCCEEDED", "FAILED", "CANCELLED", "SUBMISSION_UNKNOWN"].includes(job.status)) return job;
    const task = await this.provider.getGenerationStatus(job.externalJobId);
    let next: VideoGenerationJob;
    if (task.status === "SUCCEEDED") {
      next = await this.processSuccessfulTask(job, task.externalJobId, task.resultUrl ?? job.resultUrl, task.usage);
    } else {
      next = VideoGenerationJobSchema.parse({
        ...job,
        status: task.status,
        ...(task.resultUrl ?? job.resultUrl ? { resultUrl: task.resultUrl ?? job.resultUrl } : {}),
        updatedAt: new Date().toISOString(),
        ...(task.error ? { error: task.error } : {}),
        ...(task.usage === undefined ? {} : { providerUsage: task.usage }),
      });
    }
    await this.save(toRelativeProjectPath(`${jobsRoot}/${job.jobId}.json`), next);
    return next;
  }

  async retryImport(jobId: string, manualBytes?: Uint8Array): Promise<VideoGenerationJob> {
    const job = await this.readJob(jobId);
    if (this.mode !== "READ_WRITE") throw new EvoLinkProviderError("READ_ONLY", 403, "El proyecto está abierto en modo solo lectura.");
    const outputLocation = toRelativeProjectPath(`${resultsRoot}/${job.jobId}.mp4`);
    const now = new Date().toISOString();

    let bytes = manualBytes;
    if (!bytes) {
      let resultUrl = job.resultUrl;
      if (!resultUrl && job.externalJobId) {
        const task = await this.provider.getGenerationStatus(job.externalJobId);
        resultUrl = task.resultUrl;
      }
      if (!resultUrl) {
        throw new EvoLinkProviderError("VIDEO_RESULT_URL_MISSING", 400, "No hay URL de descarga disponible para este job. Proporciona el archivo MP4 manualmente.");
      }
      bytes = await this.provider.retrieveResult(resultUrl);
    }

    if (bytes.length < 12 || String.fromCharCode(...bytes.slice(4, 8)) !== "ftyp") {
      throw new EvoLinkProviderError("VIDEO_RESULT_INVALID", 415, "El archivo proporcionado o descargado no es un contenedor MP4 válido.");
    }

    await this.storage.writeBytesAtomic(outputLocation, bytes);
    const updated = VideoGenerationJobSchema.parse({
      ...job,
      status: "SUCCEEDED",
      outputLocation,
      updatedAt: now,
      error: undefined,
    });
    await this.save(toRelativeProjectPath(`${jobsRoot}/${job.jobId}.json`), updated);
    return updated;
  }

  async readJob(jobId: string): Promise<VideoGenerationJob> {
    if (!/^[0-9a-f-]{36}$/i.test(jobId)) throw new EvoLinkProviderError("INVALID_VIDEO_ID", 400, "El identificador de video no es válido.");
    const file = toRelativeProjectPath(`${jobsRoot}/${jobId}.json`);
    if (!(await this.storage.exists(file))) throw new EvoLinkProviderError("VIDEO_JOB_NOT_FOUND", 404, "La tarea de video no existe.");
    return VideoGenerationJobSchema.parse(JSON.parse(await this.storage.readText(file)) as unknown);
  }

  async listJobs(): Promise<VideoGenerationJob[]> {
    if (!(await this.storage.exists(jobsRoot))) return [];
    const files = await this.storage.list(jobsRoot);
    return (await Promise.all(files.filter((file) => file.toLowerCase().endsWith(".json")).map(async (file) => VideoGenerationJobSchema.parse(JSON.parse(await this.storage.readText(file)) as unknown)))).sort((a,b)=>a.createdAt.localeCompare(b.createdAt));
  }

  async readResult(job: VideoGenerationJob): Promise<Uint8Array> {
    if (job.status !== "SUCCEEDED" || !job.outputLocation) throw new EvoLinkProviderError("VIDEO_RESULT_NOT_READY", 409, "El resultado todavía no está disponible.");
    return this.storage.readBytes(job.outputLocation as RelativeProjectPath);
  }

  private async processSuccessfulTask(job: VideoGenerationJob, externalJobId: string | undefined, resultUrl: string | undefined, providerUsage?: unknown): Promise<VideoGenerationJob> {
    const outputLocation = toRelativeProjectPath(`${resultsRoot}/${job.jobId}.mp4`);
    const now = new Date().toISOString();

    if (await this.storage.exists(outputLocation)) {
      try {
        const existing = await this.storage.readBytes(outputLocation);
        if (existing.length >= 12 && String.fromCharCode(...existing.slice(4, 8)) === "ftyp") {
          return VideoGenerationJobSchema.parse({
            ...job,
            status: "SUCCEEDED",
            ...(externalJobId ? { externalJobId } : {}),
            ...(resultUrl ? { resultUrl } : {}),
            outputLocation,
            updatedAt: now,
            error: undefined,
            ...(providerUsage === undefined ? {} : { providerUsage }),
          });
        }
      } catch {
        // Fall through to download if reading existing file failed
      }
    }

    if (!resultUrl) {
      return VideoGenerationJobSchema.parse({
        ...job,
        status: "COMPLETED_PENDING_IMPORT",
        ...(externalJobId ? { externalJobId } : {}),
        updatedAt: now,
        error: "EvoLink completó la generación, pero aún no devolvió una URL de resultado.",
        ...(providerUsage === undefined ? {} : { providerUsage }),
      });
    }

    try {
      const bytes = await this.provider.retrieveResult(resultUrl);
      if (bytes.length < 12 || String.fromCharCode(...bytes.slice(4, 8)) !== "ftyp") {
        throw new EvoLinkProviderError("VIDEO_RESULT_INVALID", 415, "El archivo descargado no es un contenedor MP4 válido.");
      }
      await this.storage.writeBytesAtomic(outputLocation, bytes);
      return VideoGenerationJobSchema.parse({
        ...job,
        status: "SUCCEEDED",
        ...(externalJobId ? { externalJobId } : {}),
        resultUrl,
        outputLocation,
        updatedAt: now,
        error: undefined,
        ...(providerUsage === undefined ? {} : { providerUsage }),
      });
    } catch (downloadErr: any) {
      const errorMsg = downloadErr instanceof EvoLinkProviderError ? downloadErr.message : (downloadErr?.message ?? "Error al descargar e importar el video.");
      return VideoGenerationJobSchema.parse({
        ...job,
        status: "COMPLETED_PENDING_IMPORT",
        ...(externalJobId ? { externalJobId } : {}),
        resultUrl,
        updatedAt: now,
        error: `Completado — pendiente de importar: ${errorMsg}`.slice(0, 500),
        ...(providerUsage === undefined ? {} : { providerUsage }),
      });
    }
  }

  private async save(path: RelativeProjectPath, job: VideoGenerationJob): Promise<void> { await this.storage.writeTextAtomic(path, `${JSON.stringify(job, null, 2)}\n`); }
  private async readShot(shotId: string): Promise<ManualVideoShot> {
    if (!/^[0-9a-f-]{36}$/i.test(shotId)) throw new EvoLinkProviderError("INVALID_VIDEO_ID", 400, "El identificador de shot no es válido.");
    const file = toRelativeProjectPath(`${shotsRoot}/${shotId}.json`);
    if (!(await this.storage.exists(file))) throw new EvoLinkProviderError("VIDEO_SHOT_NOT_FOUND", 404, "El shot experimental no existe.");
    return ManualVideoShotSchema.parse(JSON.parse(await this.storage.readText(file)) as unknown);
  }
  private generationInput(shot: ManualVideoShot, parameters: RealVideoParameters, references: EvoLinkReference[]): EvoLinkGenerationInput {
    return { prompt: shot.prompt, duration: parameters.duration, quality: parameters.quality, aspect_ratio: parameters.aspectRatio, generate_audio: parameters.generateAudio, referenceInputs: references };
  }
  private assertModelCompatibility(model: EvoLinkVideoModel, references: EvoLinkReference[]): void {
    const counts = { image: 0, video: 0, audio: 0 };
    for (const reference of references) counts[reference.kind] += 1;
    if (counts.image > model.maxImages || counts.video > model.maxVideos || counts.audio > model.maxAudios) throw new EvoLinkProviderError("VIDEO_REFERENCE_LIMIT", 422, "Las referencias exceden las capacidades del modelo seleccionado.");
    if (counts.audio && model.capabilities.audioReference !== "VERIFIED") throw new EvoLinkProviderError("VIDEO_REFERENCE_INCOMPATIBLE", 422, "El modelo no admite referencias de audio verificadas.");
    if (model.mode === "IMAGE_TO_VIDEO" && counts.image < 1) throw new EvoLinkProviderError("VIDEO_REFERENCE_REQUIRED", 422, "Este modelo requiere una imagen inicial.");
    if (model.mode === "REFERENCE_TO_VIDEO" && counts.image + counts.video === 0) throw new EvoLinkProviderError("VIDEO_REFERENCE_REQUIRED", 422, "Este modelo requiere al menos una referencia de imagen o video.");
  }
  private async resolveReferences(assetIds: string[], allowEmpty = false, choices: ReferenceFileChoice[] = []): Promise<(EvoLinkReference & { sourcePath: string; sha256: string; provenance: "REGISTERED_PATH" | "MIGRATION_INVENTORY" })[]> {
    const unique = [...new Set(assetIds)];
    if ((!unique.length && !allowEmpty) || unique.length > 8) throw new EvoLinkProviderError("VIDEO_REFERENCE_LIMIT", 422, "Selecciona de una a ocho referencias registradas en el proyecto.");
    if (unique.length !== assetIds.length || choices.length > unique.length || new Set(choices.map((choice) => choice.assetId)).size !== choices.length || choices.some((choice) => !unique.includes(choice.assetId))) throw new EvoLinkProviderError("VIDEO_REFERENCE_INVALID", 422, "La selección de archivos no coincide con las referencias elegidas.");
    const output: (EvoLinkReference & { sourcePath: string; sha256: string; provenance: "REGISTERED_PATH" | "MIGRATION_INVENTORY" })[] = [];
    for (const assetId of unique) {
      const asset = this.snapshot.assets.find((entry) => entry.assetId === assetId);
      const voice = this.snapshot.voices.find((entry) => entry.assetId === assetId);
      if (!asset && !voice) throw new EvoLinkProviderError("VIDEO_REFERENCE_NOT_FOUND", 404, "Una referencia no pertenece al registro de assets o voces de este proyecto.");
      const choice = choices.find((entry) => entry.assetId === assetId);
      const paths = [...new Set([asset?.previewPath, asset?.localPath, ...(asset?.referencePaths ?? []), voice?.operationalPath].filter((value): value is RelativeProjectPath => value !== null && value !== undefined))];
      const relativePath = choice?.path ?? paths.find((value) => Boolean(mediaFormat(path.posix.extname(value).toLowerCase())));
      if (!relativePath || !isSafeRelativePath(relativePath)) throw new EvoLinkProviderError("VIDEO_REFERENCE_MISSING", 422, "No se encontró un archivo local compatible para una referencia seleccionada.");
      const registered = paths.includes(relativePath as RelativeProjectPath);
      const expectedHashes = registered && asset ? sourceHashesForPath(asset.sourceHashes ?? {}, relativePath) : [];
      let provenance: "REGISTERED_PATH" | "MIGRATION_INVENTORY" = "REGISTERED_PATH";
      const verifiedRecovered = choice ? await this.isVerifiedRecoveredFile?.(assetId, relativePath, choice.sha256.toLowerCase()) : false;
      if (choice && !registered && !verifiedRecovered) throw new EvoLinkProviderError("VIDEO_REFERENCE_IDENTITY_AMBIGUOUS", 422, "El archivo alternativo no coincide con una entrada verificada del inventario de migración.");
      if (choice && verifiedRecovered) provenance = "MIGRATION_INVENTORY";
      if (expectedHashes.length > 1 && provenance !== "MIGRATION_INVENTORY") throw new EvoLinkProviderError("VIDEO_REFERENCE_IDENTITY_AMBIGUOUS", 409, "El archivo tiene más de un hash registrado; no se puede resolver su identidad.");
      if (choice && !/^[a-f0-9]{64}$/i.test(choice.sha256)) throw new EvoLinkProviderError("VIDEO_REFERENCE_INVALID", 422, "El hash del archivo seleccionado no es válido.");
      const format = mediaFormat(path.posix.extname(relativePath).toLowerCase());
      if (!format) throw new EvoLinkProviderError("VIDEO_REFERENCE_INVALID", 415, "El tipo de archivo no es compatible con referencias de video.");
      let info;
      try { info = await this.storage.stat(toRelativeProjectPath(relativePath)); }
      catch { throw new EvoLinkProviderError("VIDEO_REFERENCE_MISSING", 404, "El archivo elegido ya no está disponible dentro del proyecto."); }
      if (!info.isFile || info.size > format.maxBytes) throw new EvoLinkProviderError("VIDEO_REFERENCE_INVALID", 422, "Una referencia no es archivo regular o supera el límite del modelo.");
      const bytes = await this.storage.readBytes(toRelativeProjectPath(relativePath));
      const sha256 = createHash("sha256").update(bytes).digest("hex");
      if (expectedHashes.length === 1 && sha256 !== expectedHashes[0] && provenance !== "MIGRATION_INVENTORY") throw new EvoLinkProviderError("VIDEO_REFERENCE_INTEGRITY_FAILED", 409, "El archivo no coincide con el hash registrado para este asset.");
      if (choice && sha256 !== choice.sha256.toLowerCase()) throw new EvoLinkProviderError("VIDEO_REFERENCE_INTEGRITY_FAILED", 409, "El archivo elegido cambió desde que se mostró su hash verificado.");
      if (!hasMediaSignature(bytes, format.kind)) throw new EvoLinkProviderError("VIDEO_REFERENCE_INVALID", 415, "El contenido del archivo no coincide con su tipo de imagen, video o audio.");
      output.push({ assetId, fileName: path.posix.basename(relativePath), mimeType: format.mimeType, kind: format.kind, bytes, sourcePath: relativePath, sha256, provenance });
    }
    return output;
  }
}

function mediaFormat(ext: string): { kind: EvoLinkReference["kind"]; mimeType: string; maxBytes: number } | undefined {
  if ([".png", ".jpg", ".jpeg", ".webp"].includes(ext)) return { kind: "image", mimeType: ext === ".png" ? "image/png" : ext === ".webp" ? "image/webp" : "image/jpeg", maxBytes: 30*1024*1024 };
  if ([".mp4", ".mov"].includes(ext)) return { kind: "video", mimeType: ext === ".mov" ? "video/quicktime" : "video/mp4", maxBytes: 50*1024*1024 };
  if ([".wav", ".mp3", ".m4a", ".aac", ".flac", ".ogg"].includes(ext)) return { kind: "audio", mimeType: ext === ".wav" ? "audio/wav" : ext === ".mp3" ? "audio/mpeg" : ext === ".m4a" ? "audio/mp4" : ext === ".aac" ? "audio/aac" : ext === ".flac" ? "audio/flac" : "audio/ogg", maxBytes: 15*1024*1024 };
  return undefined;
}
function sourceHashesForPath(sourceHashes: Record<string, string>, relativePath: string): string[] {
  const basename = relativePath.split("/").at(-1)?.toLocaleLowerCase();
  return [...new Set(Object.entries(sourceHashes).filter(([pathKey]) => pathKey.replaceAll("\\", "/") === relativePath || pathKey.replaceAll("\\", "/").split("/").at(-1)?.toLocaleLowerCase() === basename).map(([, hash]) => hash.toLowerCase()).filter((hash) => /^[a-f0-9]{64}$/.test(hash)))];
}
function isSafeRelativePath(value: string): boolean { return Boolean(value) && !value.startsWith("/") && !/^[a-z]:/i.test(value) && !value.includes("\\") && value.split("/").every((part) => Boolean(part) && part !== "." && part !== ".."); }
function hasMediaSignature(bytes: Uint8Array, kind: EvoLinkReference["kind"]): boolean {
  const ascii = (start: number, end: number) => String.fromCharCode(...bytes.subarray(start, end));
  if (kind === "image") return bytes.length >= 8 && ([137,80,78,71,13,10,26,10].every((value,index) => bytes[index] === value) || bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255 || ascii(0,4) === "RIFF" && ascii(8,12) === "WEBP" || ["GIF87a","GIF89a"].includes(ascii(0,6)));
  if (kind === "video") return bytes.length >= 12 && ascii(4,8) === "ftyp";
  return ascii(0,4) === "OggS" || ascii(0,3) === "ID3" || bytes[0] === 255 && (bytes[1]! & 224) === 224 || ascii(0,4) === "RIFF" && ascii(8,12) === "WAVE" || ascii(4,8) === "ftyp";
}
function safeError(error: unknown): string { return error instanceof EvoLinkProviderError ? error.message : "La llamada al proveedor no se pudo completar. No se reintentó automáticamente."; }

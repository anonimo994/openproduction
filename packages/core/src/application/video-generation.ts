import { randomUUID } from "node:crypto";
import { VideoGenerationJobSchema, ManualVideoShotSchema, type AdaptationShotLink, type ManualVideoShot, type VideoGenerationJob } from "../domain/video-generation.js";
import { resolveAssetId, toRelativeProjectPath, type ProjectSnapshot, type RelativeProjectPath } from "../domain/model.js";
import type { WritableProjectStorage } from "./ports/project-storage.js";

const shotsRoot = toRelativeProjectPath(".studio/video-generation/shots");
const jobsRoot = toRelativeProjectPath(".studio/video-generation/jobs");
const resultsRoot = toRelativeProjectPath(".studio/video-generation/results");

export type VideoGenerationRequest = {
  projectId: string;
  shot: ManualVideoShot;
  jobId: string;
  modelId?: string;
  parameters?: Record<string, unknown>;
  referenceInputs?: Array<{ assetId: string; fileName: string; mimeType: string; kind: "image" | "video" | "audio"; bytes: Uint8Array }>;
};
export type VideoGenerationSubmission = {
  jobId: string;
  status: "QUEUED" | "RUNNING" | "SUCCEEDED" | "FAILED" | "CANCELLED" | "SUBMISSION_UNKNOWN";
  externalJobId?: string;
  resultUrl?: string;
  error?: string;
  usage?: unknown;
};
export interface VideoProvider {
  readonly providerId: string;
  readonly modelId: string;
  createGeneration(request: VideoGenerationRequest): Promise<VideoGenerationSubmission>;
  getGenerationStatus(jobId: string): Promise<VideoGenerationSubmission>;
  retrieveResult(jobId: string): Promise<Uint8Array>;
}

/** Fixture-backed adapter. It is only used by the explicit local simulation action. */
export class LocalFixtureVideoProvider implements VideoProvider {
  readonly providerId = "local-fixture";
  readonly modelId = "mdn-flower-playback-fixture";
  private readonly jobs = new Set<string>();
  constructor(private readonly fixtureBytes: Uint8Array) {
    if (!isMp4(this.fixtureBytes)) throw new Error("The local video simulation fixture is not a valid MP4 container");
  }
  async createGeneration(request: VideoGenerationRequest): Promise<VideoGenerationSubmission> {
    this.jobs.add(request.jobId);
    return { jobId: request.jobId, status: "SUCCEEDED" };
  }
  async getGenerationStatus(jobId: string): Promise<VideoGenerationSubmission> {
    if (!this.jobs.has(jobId)) throw new VideoGenerationError(404, "VIDEO_JOB_NOT_FOUND", "La tarea simulada no existe.");
    return { jobId, status: "SUCCEEDED" };
  }
  async retrieveResult(jobId: string): Promise<Uint8Array> {
    if (!this.jobs.has(jobId)) throw new VideoGenerationError(404, "VIDEO_JOB_NOT_FOUND", "La tarea simulada no existe.");
    return this.fixtureBytes;
  }
}

export class VideoGenerationError extends Error {
  constructor(readonly status: number, readonly code: string, message: string) { super(message); }
}

export class VideoGenerationService {
  constructor(
    private readonly mode: "READ_ONLY" | "READ_WRITE",
    private readonly storage: WritableProjectStorage,
    private readonly snapshot: ProjectSnapshot,
    private readonly provider: VideoProvider,
    private readonly clock: () => string = () => new Date().toISOString(),
  ) {}

  async listShots(): Promise<ManualVideoShot[]> {
    if (!(await this.storage.exists(shotsRoot))) return [];
    const entries = await this.storage.list(shotsRoot);
    return (await Promise.all(entries.filter((item) => item.toLowerCase().endsWith(".json")).map(async (item) =>
      ManualVideoShotSchema.parse(JSON.parse(await this.storage.readText(item)) as unknown)))).sort((a,b)=>a.createdAt.localeCompare(b.createdAt));
  }

  async listJobs(): Promise<VideoGenerationJob[]> {
    if (!(await this.storage.exists(jobsRoot))) return [];
    const entries = await this.storage.list(jobsRoot);
    return (await Promise.all(entries.filter((item) => item.toLowerCase().endsWith(".json")).map(async (item) =>
      VideoGenerationJobSchema.parse(JSON.parse(await this.storage.readText(item)) as unknown)))).sort((a,b)=>a.createdAt.localeCompare(b.createdAt));
  }

  async createShot(input: {
    prompt: string;
    referenceAssetId: string;
    durationSeconds: number | null;
    aspectRatio?: "9:16" | "16:9" | undefined;
    name?: string | undefined;
    referenceAssetIds?: string[] | undefined;
    referenceFiles?: Array<{ assetId: string; path: string; sha256: string; provenance?: "REGISTERED_PATH" | "MIGRATION_INVENTORY" | undefined }> | undefined;
    modelId?: string | undefined;
    quality?: string | undefined;
    generateAudio?: boolean | undefined;
    adaptationLink?: AdaptationShotLink | undefined;
  }): Promise<ManualVideoShot> {
    this.assertWritable();
    const assetId = resolveAssetId(input.referenceAssetId, this.snapshot);
    const asset = assetId ? this.snapshot.assets.find((item) => item.assetId === assetId) : undefined;
    if (!asset) throw new VideoGenerationError(404, "VIDEO_REFERENCE_NOT_FOUND", "El asset de referencia no está disponible en este proyecto.");
    const choice = input.referenceFiles?.find((f) => f.assetId === assetId);
    const referencePath = (choice ? choice.path : asset.previewPath) as RelativeProjectPath | undefined;
    if (!referencePath) throw new VideoGenerationError(422, "VIDEO_REFERENCE_MISSING", "El asset no tiene una referencia visual seleccionable.");
    const referenceBytes = await this.storage.readBytes(referencePath);
    if (!isImage(referenceBytes, referencePath)) throw new VideoGenerationError(422, "VIDEO_REFERENCE_INVALID", "La referencia visual no es una imagen compatible.");
    if (input.referenceAssetIds) {
      for (const refId of input.referenceAssetIds) {
        const resolvedRefId = resolveAssetId(refId, this.snapshot);
        const refAsset = resolvedRefId ? this.snapshot.assets.find((item) => item.assetId === resolvedRefId) : undefined;
        if (!refAsset) throw new VideoGenerationError(404, "VIDEO_REFERENCE_NOT_FOUND", `La referencia ${refId} no está disponible en este proyecto.`);
      }
    }
    const shot = ManualVideoShotSchema.parse({
      shotId: randomUUID(),
      name: input.name?.trim() || undefined,
      prompt: input.prompt.trim(),
      referenceAssetId: assetId,
      referencePath,
      aspectRatio: input.aspectRatio ?? "9:16",
      durationSeconds: input.durationSeconds,
      label: "EXPERIMENTAL",
      createdAt: this.now(),
      referenceAssetIds: input.referenceAssetIds?.length ? input.referenceAssetIds : undefined,
      referenceFiles: input.referenceFiles?.length ? input.referenceFiles.map((f) => ({
        assetId: f.assetId,
        path: f.path,
        sha256: f.sha256.toLowerCase(),
        provenance: f.provenance ?? "REGISTERED_PATH",
      })) : undefined,
      modelId: input.modelId || undefined,
      quality: input.quality || undefined,
      generateAudio: input.generateAudio !== undefined ? input.generateAudio : undefined,
      ...(input.adaptationLink ? { adaptationLink: input.adaptationLink } : {}),
    });
    await this.storage.writeTextAtomic(toRelativeProjectPath(`${shotsRoot}/${shot.shotId}.json`), `${JSON.stringify(shot, null, 2)}\n`);
    return shot;
  }

  async simulateGeneration(shotId: string): Promise<VideoGenerationJob> {
    this.assertWritable();
    const shotPath = toRelativeProjectPath(`${shotsRoot}/${safeId(shotId)}.json`);
    if (!(await this.storage.exists(shotPath))) throw new VideoGenerationError(404, "VIDEO_SHOT_NOT_FOUND", "El shot experimental no existe.");
    const shot = ManualVideoShotSchema.parse(JSON.parse(await this.storage.readText(shotPath)) as unknown);
    const jobId = randomUUID();
    const submission = await this.provider.createGeneration({ projectId: this.snapshot.metadata.projectId ?? "", shot, jobId });
    const status = await this.provider.getGenerationStatus(submission.jobId);
    const now = this.now();
    const jobPath = toRelativeProjectPath(`${jobsRoot}/${jobId}.json`);
    let jobData: VideoGenerationJob = {
      jobId, shotId, providerId: this.provider.providerId, modelId: this.provider.modelId, prompt: shot.prompt,
      referenceAssetIds: [shot.referenceAssetId], aspectRatio: shot.aspectRatio, durationSeconds: shot.durationSeconds,
      status: status.status, createdAt: now, updatedAt: now, executionKind: "SIMULATION",
      fixtureSource: "MDN shared-assets/videos/flower.mp4 (playback fixture; not Vertoria-generated)",
    };
    if (status.status === "SUCCEEDED") {
      const outputLocation = toRelativeProjectPath(`${resultsRoot}/${jobId}.mp4`);
      const bytes = await this.provider.retrieveResult(jobId);
      if (!isMp4(bytes)) throw new VideoGenerationError(502, "VIDEO_RESULT_INVALID", "El fixture local no produjo un contenedor MP4 válido.");
      await this.storage.writeBytesAtomic(outputLocation, bytes);
      jobData = { ...jobData, outputLocation, updatedAt: this.now() };
    }
    const job = VideoGenerationJobSchema.parse(jobData);
    await this.storage.writeTextAtomic(jobPath, `${JSON.stringify(job, null, 2)}\n`);
    return job;
  }

  async getJob(jobId: string): Promise<VideoGenerationJob> {
    const jobPath = toRelativeProjectPath(`${jobsRoot}/${safeId(jobId)}.json`);
    if (!(await this.storage.exists(jobPath))) throw new VideoGenerationError(404, "VIDEO_JOB_NOT_FOUND", "La tarea de video no existe.");
    return VideoGenerationJobSchema.parse(JSON.parse(await this.storage.readText(jobPath)) as unknown);
  }

  async readResult(job: VideoGenerationJob): Promise<Uint8Array> {
    if (job.status !== "SUCCEEDED" || !job.outputLocation) throw new VideoGenerationError(409, "VIDEO_RESULT_NOT_READY", "El resultado de video aún no está disponible.");
    return this.storage.readBytes(job.outputLocation as RelativeProjectPath);
  }

  private assertWritable() {
    if (this.mode !== "READ_WRITE") throw new VideoGenerationError(403, "READ_ONLY", "El proyecto está abierto en modo solo lectura.");
  }
  private now() {
    const value = this.clock();
    if (!Number.isFinite(Date.parse(value)) || !value.endsWith("Z")) throw new VideoGenerationError(500, "INVALID_CLOCK", "No se pudo fechar la operación local.");
    return value;
  }
}

function safeId(id: string) {
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(id)) throw new VideoGenerationError(400, "INVALID_VIDEO_ID", "El identificador de video no es válido.");
  return id;
}
function isMp4(bytes: Uint8Array) { return bytes.length >= 12 && String.fromCharCode(...bytes.subarray(4, 8)) === "ftyp"; }
function isImage(bytes: Uint8Array, path: string) {
  const ext = path.toLowerCase().split(".").pop();
  if (ext === "png") return bytes.length >= 8 && [137,80,78,71,13,10,26,10].every((n,i)=>bytes[i]===n);
  if (ext === "jpg" || ext === "jpeg") return bytes.length >= 3 && bytes[0]===255 && bytes[1]===216 && bytes[2]===255;
  if (ext === "webp") return bytes.length >= 12 && String.fromCharCode(...bytes.subarray(0,4)) === "RIFF" && String.fromCharCode(...bytes.subarray(8,12)) === "WEBP";
  return false;
}

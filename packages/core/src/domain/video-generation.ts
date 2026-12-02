import { z } from "zod";

export const VideoGenerationStatusSchema = z.enum(["QUEUED", "RUNNING", "COMPLETED_PENDING_IMPORT", "SUCCEEDED", "FAILED", "CANCELLED", "SUBMISSION_UNKNOWN"]);
export const AdaptationShotLinkSchema = z.object({
  projectId: z.string().min(1).max(200),
  workId: z.string().min(1).max(160),
  strategyId: z.string().min(1).max(160),
  workTitle: z.string().min(1).max(200),
  narrativeOrigin: z.object({ editorialWorkId: z.uuid(), nodeId: z.uuid(), label: z.string().min(1).max(500) }).strict().optional(),
}).strict();
export const ManualVideoShotSchema = z.object({
  shotId: z.uuid(),
  name: z.string().min(1).max(200).optional(),
  prompt: z.string().min(1).max(5000),
  referenceAssetId: z.string().min(1).max(160),
  referencePath: z.string().min(1).max(1000),
  aspectRatio: z.enum(["9:16", "16:9"]),
  durationSeconds: z.number().int().positive().max(60).nullable(),
  label: z.literal("EXPERIMENTAL"),
  createdAt: z.iso.datetime({ offset: false }),
  referenceAssetIds: z.array(z.string().min(1).max(160)).max(8).optional(),
  referenceFiles: z.array(z.object({ assetId: z.string().min(1).max(160), path: z.string().min(1).max(1000), sha256: z.string().regex(/^[a-f0-9]{64}$/i), provenance: z.enum(["REGISTERED_PATH", "MIGRATION_INVENTORY"]) }).strict()).max(8).optional(),
  modelId: z.string().min(1).max(160).optional(),
  quality: z.string().max(80).optional(),
  generateAudio: z.boolean().optional(),
  adaptationLink: AdaptationShotLinkSchema.optional(),
}).strict();
export const VideoGenerationJobSchema = z.object({
  jobId: z.uuid(),
  shotId: z.uuid(),
  providerId: z.string().min(1).max(80),
  modelId: z.string().min(1).max(160),
  prompt: z.string().min(1).max(5000),
  referenceAssetIds: z.array(z.string().min(1).max(160)).min(1).max(8),
  referenceFiles: z.array(z.object({ assetId: z.string().min(1).max(160), path: z.string().min(1).max(1000), sha256: z.string().regex(/^[a-f0-9]{64}$/i), provenance: z.enum(["REGISTERED_PATH", "MIGRATION_INVENTORY"]) }).strict()).max(8).optional(),
  aspectRatio: z.string().min(1).max(16),
  durationSeconds: z.number().int().positive().max(60).nullable(),
  status: VideoGenerationStatusSchema,
  externalJobId: z.string().min(1).max(240).optional(),
  resultUrl: z.string().max(2000).optional(),
  outputLocation: z.string().min(1).max(1000).optional(),
  parameters: z.record(z.string(), z.unknown()).optional(),
  estimatedCostUsd: z.number().finite().nonnegative().optional(),
  actualCostUsd: z.number().finite().nonnegative().optional(),
  currency: z.string().length(3).optional(),
  pricingVersion: z.string().max(160).optional(),
  priceScope: z.enum(["public_default", "account_quote", "unknown"]).optional(),
  providerUsage: z.unknown().optional(),
  createdAt: z.iso.datetime({ offset: false }),
  updatedAt: z.iso.datetime({ offset: false }),
  error: z.string().max(500).optional(),
  executionKind: z.enum(["SIMULATION", "REAL"]),
  fixtureSource: z.string().min(1).max(500).optional(),
}).strict().superRefine((job, ctx) => {
  if (job.status === "SUCCEEDED" && !job.outputLocation) ctx.addIssue({ code: "custom", path: ["outputLocation"], message: "successful jobs require an output" });
  if (job.executionKind === "SIMULATION" && !job.fixtureSource) ctx.addIssue({ code: "custom", path: ["fixtureSource"], message: "simulation jobs require a fixture source" });
  if (job.executionKind === "REAL" && !job.externalJobId && job.status !== "SUBMISSION_UNKNOWN") ctx.addIssue({ code: "custom", path: ["externalJobId"], message: "real jobs require an external task id" });
});

export type VideoGenerationStatus = z.infer<typeof VideoGenerationStatusSchema>;
export type ManualVideoShot = z.infer<typeof ManualVideoShotSchema>;
export type AdaptationShotLink = z.infer<typeof AdaptationShotLinkSchema>;
export type VideoGenerationJob = z.infer<typeof VideoGenerationJobSchema>;

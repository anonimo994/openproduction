import { createHash } from "node:crypto";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ProjectSnapshot } from "../packages/core/src/domain/model.js";
import { EvoLinkProviderError, type EvoLinkEstimate, type EvoLinkVideoProvider } from "../packages/core/src/infrastructure/evolink-video-provider.js";
import { LocalProjectStorage } from "../packages/core/src/infrastructure/storage/local-project-storage.js";
import { EvoLinkVideoGeneration, type RealVideoParameters, type ReferenceFileChoice } from "../apps/server/src/evolink-video-generation.js";

const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+nmZsAAAAASUVORK5CYII=", "base64");
const parameters: RealVideoParameters = { duration: 4, quality: "480p", aspectRatio: "9:16", generateAudio: true };
const estimate: EvoLinkEstimate = { estimateId: "provider-estimate", modelId: "seedance-2.0-mini-image-to-video", estimatedCostUsd: 0.16, currency: "USD", priceUnit: "output_second", pricingVersion: "test", freshUntil: new Date(Date.now() + 60_000).toISOString(), pricingScope: "public_default", finalSettlementMayDiffer: true, warning: "Test only" };
const roots: string[] = [];
afterEach(async () => { await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true }))); });

async function service(options: { mode?: "READ_ONLY" | "READ_WRITE"; status?: string; filePath?: string; expectedHash?: string; bytes?: Uint8Array; exists?: boolean; assetCount?: number; recovered?: (assetId: string, relativePath: string, sha256: string) => Promise<boolean> } = {}) {
  const root = await mkdtemp(path.join(os.tmpdir(), "vertoria-video-reference-")); roots.push(root);
  await mkdir(path.join(root, "assets"), { recursive: true });
  const filePath = options.filePath ?? "assets/original.png";
  if (options.exists !== false) { const absolute = path.join(root, ...filePath.split("/")); await mkdir(path.dirname(absolute), { recursive: true }); await writeFile(absolute, options.bytes ?? png); }
  const bytes = options.bytes ?? png;
  const sourceHashes = options.expectedHash ? { [filePath]: options.expectedHash } : {};
  const assets = Array.from({ length: options.assetCount ?? 1 }, (_, index) => ({ assetId: index ? `CHAR_TEST_${index}` : "CHAR_TEST", displayName: "Test", type: "CHARACTER", canonicalStatus: options.status ?? "ACTIVE_REFERENCE", localPath: index ? `assets/sample-${index}.png` : filePath, previewPath: null, referencePaths: [], aliases: [], sourceHashes: index ? {} : sourceHashes }));
  for (let index = 1; index < assets.length; index++) await writeFile(path.join(root, "assets", `sample-${index}.png`), png);
  const snapshot = { assets, voices: [], metadata: {} } as unknown as ProjectSnapshot;
  const provider = { estimate: vi.fn().mockResolvedValue(estimate), createGeneration: vi.fn(), getGenerationStatus: vi.fn(), retrieveResult: vi.fn() } as unknown as EvoLinkVideoProvider;
  return { root, provider, instance: new EvoLinkVideoGeneration(options.mode ?? "READ_ONLY", new LocalProjectStorage(root), snapshot, provider, options.recovered), filePath, bytes };
}

describe("V3 asset eligibility and file identity", () => {
  it.each(["ACTIVE_REFERENCE", "HISTORICAL"])("quotes a %s asset with a hash-verified registered original in READ_ONLY", async status => {
    const bytesHash = createHash("sha256").update(png).digest("hex");
    const { instance, provider } = await service({ status, expectedHash: bytesHash });
    const result = await instance.estimateDraft("Camera moves slowly", "seedance-2.0-mini-image-to-video", parameters, ["CHAR_TEST"]);
    expect(result).toMatchObject({ estimate: { estimatedCostUsd: 0.16 }, referenceKinds: ["image"] });
    expect(provider.estimate).toHaveBeenCalledTimes(1);
    expect(provider.createGeneration).not.toHaveBeenCalled();
  });

  it("requires and verifies explicit choice of a different-hash inventory alternative", async () => {
    const originalHash = "f".repeat(64);
    const alternateHash = createHash("sha256").update(png).digest("hex");
    const resolver = vi.fn(async (assetId: string, relativePath: string, sha256: string) => assetId === "CHAR_TEST" && relativePath === "archive/alternate.png" && sha256 === alternateHash);
    const { instance, provider, root } = await service({ status: "HISTORICAL", expectedHash: originalHash, recovered: resolver });
    await mkdir(path.join(root, "archive"), { recursive: true });
    await writeFile(path.join(root, "archive", "alternate.png"), png);
    const file: ReferenceFileChoice = { assetId: "CHAR_TEST", path: "archive/alternate.png", sha256: alternateHash };
    const resolved = await instance.estimateDraft("Use chosen alternative", "seedance-2.0-mini-image-to-video", parameters, ["CHAR_TEST"], [file]);
    expect(resolved.referenceKinds).toEqual(["image"]);
    expect(resolver).toHaveBeenCalledWith("CHAR_TEST", file.path, alternateHash);
    expect(provider.estimate).toHaveBeenCalledTimes(1);
    const quoteInput = (provider.estimate as ReturnType<typeof vi.fn>).mock.calls[0]?.[1] as { referenceInputs: { fileName: string; bytes: Uint8Array }[] };
    expect(quoteInput.referenceInputs).toMatchObject([{ fileName: "alternate.png" }]);
    expect(Buffer.from(quoteInput.referenceInputs[0]!.bytes)).toEqual(png);
  });

  it("rejects an unverified alternate path without contacting pricing", async () => {
    const alternateHash = createHash("sha256").update(png).digest("hex");
    const { instance, provider } = await service({ status: "HISTORICAL", recovered: async () => false });
    await expect(instance.estimateDraft("Prompt", "seedance-2.0-mini-image-to-video", parameters, ["CHAR_TEST"], [{ assetId: "CHAR_TEST", path: "archive/other.png", sha256: alternateHash }])).rejects.toMatchObject({ code: "VIDEO_REFERENCE_IDENTITY_AMBIGUOUS" });
    expect(provider.estimate).not.toHaveBeenCalled();
  });

  it("rejects a wrong registered hash and a missing file before pricing", async () => {
    const wrongHash = "0".repeat(64);
    const wrong = await service({ expectedHash: wrongHash });
    await expect(wrong.instance.estimateDraft("Prompt", "seedance-2.0-mini-image-to-video", parameters, ["CHAR_TEST"])).rejects.toMatchObject({ code: "VIDEO_REFERENCE_INTEGRITY_FAILED" });
    expect(wrong.provider.estimate).not.toHaveBeenCalled();
    const missing = await service({ filePath: "assets/missing.png", exists: false });
    await expect(missing.instance.estimateDraft("Prompt", "seedance-2.0-mini-image-to-video", parameters, ["CHAR_TEST"])).rejects.toMatchObject({ code: "VIDEO_REFERENCE_MISSING" });
    expect(missing.provider.estimate).not.toHaveBeenCalled();
  });

  it("blocks references beyond the model limit and never submits from READ_ONLY", async () => {
    const incompatible = await service({ assetCount: 3 });
    await expect(incompatible.instance.estimateDraft("Prompt", "seedance-2.0-mini-image-to-video", parameters, ["CHAR_TEST", "CHAR_TEST_1", "CHAR_TEST_2"])).rejects.toMatchObject({ code: "VIDEO_REFERENCE_LIMIT" });
    expect(incompatible.provider.estimate).not.toHaveBeenCalled();
    const { instance, provider } = await service();
    await expect(instance.submit("00000000-0000-4000-8000-000000000001", "seedance-2.0-mini-image-to-video", parameters, ["CHAR_TEST"], estimate)).rejects.toMatchObject({ code: "READ_ONLY" });
    expect(provider.createGeneration).not.toHaveBeenCalled();
    expect(provider.estimate).not.toHaveBeenCalled();
  });

  it("sets COMPLETED_PENDING_IMPORT when EvoLink task succeeds but download fails", async () => {
    const { instance, provider, root } = await service({ mode: "READ_WRITE" });
    const shotId = "00000000-0000-4000-8000-000000000001";
    await mkdir(path.join(root, ".studio/video-generation/shots"), { recursive: true });
    await writeFile(path.join(root, `.studio/video-generation/shots/${shotId}.json`), JSON.stringify({
      shotId, prompt: "Prompt", referenceAssetId: "CHAR_TEST", referencePath: "assets/original.png", aspectRatio: "9:16", durationSeconds: 4, label: "EXPERIMENTAL", createdAt: "2026-01-01T00:00:00Z"
    }));
    const jobId = "11111111-1111-4111-8111-111111111111";
    await mkdir(path.join(root, ".studio/video-generation/jobs"), { recursive: true });
    const initialJob = {
      jobId, shotId, providerId: "evolink", modelId: "seedance-2.0-mini-image-to-video", prompt: "Prompt",
      referenceAssetIds: ["CHAR_TEST"], aspectRatio: "9:16", durationSeconds: 4, status: "RUNNING",
      externalJobId: "task-existing-123", createdAt: "2026-01-01T00:00:00Z", updatedAt: "2026-01-01T00:00:00Z", executionKind: "REAL"
    };
    await writeFile(path.join(root, `.studio/video-generation/jobs/${jobId}.json`), JSON.stringify(initialJob));

    (provider.getGenerationStatus as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
      jobId: "task-existing-123", externalJobId: "task-existing-123", status: "SUCCEEDED", resultUrl: "https://example.com/video.mp4"
    });
    (provider.retrieveResult as ReturnType<typeof vi.fn>).mockRejectedValueOnce(new EvoLinkProviderError("VIDEO_RESULT_DOWNLOAD_FAILED", 502, "CDN unreachable"));

    const refreshed = await instance.refresh(initialJob as any);
    expect(refreshed.status).toBe("COMPLETED_PENDING_IMPORT");
    expect(refreshed.resultUrl).toBe("https://example.com/video.mp4");
    expect(refreshed.outputLocation).toBeUndefined();
    expect(refreshed.error).toContain("Completado — pendiente de importar: CDN unreachable");
  });

  it("refreshes SUCCEEDED and writes valid MP4 when download succeeds", async () => {
    const { instance, provider, root } = await service({ mode: "READ_WRITE" });
    const jobId = "22222222-2222-4222-8222-222222222222";
    await mkdir(path.join(root, ".studio/video-generation/jobs"), { recursive: true });
    const job = {
      jobId, shotId: "00000000-0000-4000-8000-000000000001", providerId: "evolink", modelId: "seedance-2.0-mini-image-to-video", prompt: "Prompt",
      referenceAssetIds: ["CHAR_TEST"], aspectRatio: "9:16", durationSeconds: 4, status: "COMPLETED_PENDING_IMPORT",
      externalJobId: "task-existing-123", resultUrl: "https://example.com/video.mp4", createdAt: "2026-01-01T00:00:00Z", updatedAt: "2026-01-01T00:00:00Z", executionKind: "REAL"
    };
    await writeFile(path.join(root, `.studio/video-generation/jobs/${jobId}.json`), JSON.stringify(job));

    const validMp4 = Buffer.concat([Buffer.from([0, 0, 0, 20]), Buffer.from("ftypisom"), Buffer.from([0, 0, 0, 1]), Buffer.from("isommp42")]);
    (provider.getGenerationStatus as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
      jobId: "task-existing-123", externalJobId: "task-existing-123", status: "SUCCEEDED", resultUrl: "https://example.com/video.mp4"
    });
    (provider.retrieveResult as ReturnType<typeof vi.fn>).mockResolvedValueOnce(new Uint8Array(validMp4));

    const updated = await instance.refresh(job as any);
    expect(updated.status).toBe("SUCCEEDED");
    expect(updated.outputLocation).toBe(".studio/video-generation/results/22222222-2222-4222-8222-222222222222.mp4");
    expect(updated.error).toBeUndefined();

    // Verify file exists on disk
    const onDisk = await instance.readResult(updated);
    expect(Buffer.from(onDisk)).toEqual(validMp4);
  });
});

import { describe, expect, it, vi } from "vitest";
import { getEvoLinkVideoModel } from "../packages/core/src/domain/evolink-video.js";
import type { VideoProvider } from "../packages/core/src/application/video-generation.js";
import { EvoLinkProviderError, EvoLinkVideoProvider } from "../packages/core/src/infrastructure/evolink-video-provider.js";

const model = getEvoLinkVideoModel("seedance-2.0-mini-image-to-video")!;
const referenceModel = getEvoLinkVideoModel("seedance-2.0-mini-reference-to-video")!;
const freshUntil = new Date(Date.now() + 60_000).toISOString();
const png = { assetId: "a", fileName: "reference.png", mimeType: "image/png", kind: "image" as const, bytes: new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 0]) };

describe("EvoLinkVideoProvider", () => {
  it("estimates from the current public pricing rule and rejects stale rules", async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(new Response(JSON.stringify({
      meta: { pricing_version: "test-v1", fresh_until: freshUntil },
      models: [{ model_id: model.id, components: [{ unit: "second", rate: { usd: 0.04 }, minimum_charge: { usd: 0.07 }, quantity_rule: { op: "variable", name: "duration" } }], parameters: [{ name: "duration", default: 4, minimum: "1", maximum: "15" }] }],
    }), { status: 200, headers: { "content-type": "application/json" } }));
    const provider = new EvoLinkVideoProvider({ fetcher });
    const estimate = await provider.estimate(model, { prompt: "A test shot", duration: 4, referenceInputs: [] });
    expect(estimate.estimatedCostUsd).toBe(0.16);
    expect(estimate.pricingVersion).toBe("test-v1");
    fetcher.mockResolvedValueOnce(new Response(JSON.stringify({
      meta: { pricing_version: "old", fresh_until: "2000-01-01T00:00:00Z" },
      models: [{ model_id: model.id, components: [{ unit: "second", rate: { usd: 0.04 }, quantity_rule: { op: "constant", value: 1 } }] }],
    }), { status: 200 }));
    await expect(provider.estimate(model, { prompt: "A test shot", duration: 4, referenceInputs: [] })).rejects.toMatchObject({ code: "VIDEO_COST_UNAVAILABLE" });
  });

  it("supports EvoLink catalog pricing schema v2 using published units and minimum charge", async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(new Response(JSON.stringify({
      meta: { schema_version: "2", pricing_version: "catalog-v2", fresh_until: freshUntil },
      models: [{ model_id: model.id, settlement_basis: "request_only", components: [{
        role: "video_output", unit: "output_second", rate: { usd: "0.03970588" },
        minimum_charge: { usd: "0.07353529" }, billing_rule: "per_second", tiers: [],
      }] }],
    }), { status: 200, headers: { "content-type": "application/json" } }));
    const estimate = await new EvoLinkVideoProvider({ fetcher }).estimate(model, { prompt: "Synthetic only", duration: 4, referenceInputs: [] });
    expect(estimate).toMatchObject({ estimatedCostUsd: 0.158824, pricingVersion: "catalog-v2", pricingScope: "public_default" });
  });

  it("does not upload or submit without the server-side credential", async () => {
    const fetcher = vi.fn<typeof fetch>();
    const provider = new EvoLinkVideoProvider({ fetcher });
    await expect(provider.create(model, { prompt: "A test shot", duration: 4, referenceInputs: [] })).rejects.toMatchObject({ code: "CREDENCIAL_RUNTIME_PENDIENTE" });
    expect(fetcher).not.toHaveBeenCalled();
  });

  it("rejects invalid parameters and catalog-only models before network access", async () => {
    const fetcher = vi.fn<typeof fetch>();
    const provider = new EvoLinkVideoProvider({ apiKey: "test-only-secret", fetcher });
    await expect(provider.create(model, { prompt: "A test shot", duration: 3, referenceInputs: [png] })).rejects.toMatchObject({ code: "VIDEO_DURATION_INVALID" });
    const catalogOnly = getEvoLinkVideoModel("veo-3.1-fast-generate-preview")!;
    await expect(provider.create(catalogOnly, { prompt: "A test shot", duration: 4, referenceInputs: [] })).rejects.toMatchObject({ code: "VIDEO_MODEL_NOT_IMPLEMENTED" });
    expect(fetcher).not.toHaveBeenCalled();
  });

  it("implements the shared VideoProvider create/status/result contract", async () => {
    const fetcher = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(new Response(JSON.stringify({ file_url: "https://example.com/reference.png" }), { status: 200 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ id: "task-test_1234", status: "pending" }), { status: 200 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ id: "task-test_1234", status: "processing" }), { status: 200 }));
    const adapter: VideoProvider = new EvoLinkVideoProvider({ apiKey: "test-only-secret", fetcher, filesBase: "https://files.example.test", apiBase: "https://api.example.test" });
    const submission = await adapter.createGeneration({
      projectId: "project-test", jobId: "job-test",
      shot: { shotId: "shot-test", prompt: "Camera drifts slowly", referenceAssetId: "asset-a", referencePath: "assets/ref.png", aspectRatio: "9:16", durationSeconds: 4, label: "EXPERIMENTAL", createdAt: "2026-01-01T00:00:00Z" },
      modelId: model.id, parameters: { duration: 4, quality: "480p", aspectRatio: "9:16", generateAudio: true }, referenceInputs: [png],
    });
    expect(submission).toMatchObject({ jobId: "job-test", externalJobId: "task-test_1234", status: "QUEUED" });
    const status = await adapter.getGenerationStatus(submission.externalJobId!);
    expect(status).toMatchObject({ externalJobId: "task-test_1234", status: "RUNNING" });
    expect(adapter.providerId).toBe("evolink");
  });

  it("validates references before any upload and submits once after a successful mock upload", async () => {
    const fetcher = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(new Response(JSON.stringify({ file_url: "https://example.com/reference.png" }), { status: 200 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ id: "task-test_1234", status: "pending" }), { status: 200 }));
    const provider = new EvoLinkVideoProvider({ apiKey: "test-only-secret", fetcher, filesBase: "https://files.example.test", apiBase: "https://api.example.test" });
    const invalid = { assetId: "a", fileName: "wrong.png", mimeType: "image/png", kind: "image" as const, bytes: new Uint8Array([1, 2, 3]) };
    await expect(provider.create(model, { prompt: "A test shot", duration: 4, referenceInputs: [invalid] })).rejects.toMatchObject({ code: "VIDEO_REFERENCE_INVALID" });
    expect(fetcher).not.toHaveBeenCalled();

    const png = { ...invalid, bytes: new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 0]) };
    const task = await provider.create(model, { prompt: "A test shot", duration: 4, referenceInputs: [png] });
    expect(task).toMatchObject({ externalJobId: "task-test_1234", status: "QUEUED" });
    expect(fetcher).toHaveBeenCalledTimes(2);
    const submit = fetcher.mock.calls[1]!;
    expect(submit[1]?.method).toBe("POST");
    expect(String(submit[1]?.body)).not.toContain("test-only-secret");
  });

  it("preserves provider HTTP status without leaking bearer credentials", async () => {
    const fetcher = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(new Response(JSON.stringify({ file_url: "https://example.com/reference.png" }), { status: 200 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ error: { code: "rate_limit", message: "Authorization: Bearer super-secret" } }), { status: 429 }));
    const provider = new EvoLinkVideoProvider({ apiKey: "super-secret", fetcher, apiBase: "https://api.example.test" });
    await expect(provider.create(referenceModel, { prompt: "A test shot", duration: 4, referenceInputs: [png] })).rejects.toMatchObject({ status: 429, code: "RATE_LIMIT", message: expect.not.stringContaining("super-secret") });
  });

  it("does not resubmit when the submission outcome is unknown", async () => {
    const fetcher = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(new Response(JSON.stringify({ file_url: "https://example.com/reference.png" }), { status: 200 }))
      .mockRejectedValueOnce(new Error("network lost"));
    const provider = new EvoLinkVideoProvider({ apiKey: "test-only-secret", fetcher, apiBase: "https://api.example.test" });
    await expect(provider.create(referenceModel, { prompt: "A test shot", duration: 4, referenceInputs: [png] })).rejects.toMatchObject({ code: "VIDEO_SUBMISSION_UNKNOWN" });
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it.each([400, 401, 403, 429])("maps provider HTTP %i without leaking credentials", async (status) => {
    const fetcher = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(new Response(JSON.stringify({ file_url: "https://example.com/reference.png" }), { status: 200 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ error: { code: `http_${status}`, message: "Bearer test-only-secret refused" } }), { status }));
    const provider = new EvoLinkVideoProvider({ apiKey: "test-only-secret", fetcher, filesBase: "https://files.example.test", apiBase: "https://api.example.test" });
    await expect(provider.create(referenceModel, { prompt: "A test shot", duration: 4, referenceInputs: [png] })).rejects.toMatchObject({ status, message: expect.not.stringContaining("test-only-secret") });
  });

  it("maps pending and failed task states and downloads a completed MP4 without forwarding the API key", async () => {
    const mp4 = new Uint8Array(12);
    mp4.set([0x66, 0x74, 0x79, 0x70], 4);
    const fetcher = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(new Response(JSON.stringify({ file_url: "https://example.com/reference.png" }), { status: 200 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ id: "task-test_1234", status: "completed", results: ["https://example.com/result.mp4"] }), { status: 200 }))
      .mockResolvedValueOnce(new Response(mp4, { status: 200, headers: { "content-type": "video/mp4", "content-length": "12" } }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ id: "task-test_5678", status: "pending" }), { status: 200 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ id: "task-test_5678", status: "failed", error: { message: "provider failed" } }), { status: 200 }));
    const provider = new EvoLinkVideoProvider({ apiKey: "test-only-secret", fetcher, filesBase: "https://files.example.test", apiBase: "https://api.example.test" });
    const completed = await provider.create(referenceModel, { prompt: "A test shot", duration: 4, referenceInputs: [png] });
    expect(completed.status).toBe("SUCCEEDED");
    const result = await provider.retrieveResult(completed.resultUrl!);
    expect(result).toEqual(mp4);
    expect(fetcher.mock.calls[2]?.[1]).toMatchObject({ redirect: "follow" });
    expect(fetcher.mock.calls[2]?.[1]?.headers).toBeUndefined();
    expect(await provider.status("task-test_5678")).toMatchObject({ status: "QUEUED" });
    expect(await provider.status("task-test_5678")).toMatchObject({ status: "FAILED", error: "provider failed" });
  });

  it("rejects local or non-HTTPS result URLs before downloading", async () => {
    const fetcher = vi.fn<typeof fetch>();
    const provider = new EvoLinkVideoProvider({ apiKey: "test-only-secret", fetcher });
    await expect(provider.download("http://127.0.0.1/private.mp4")).rejects.toMatchObject({ code: "VIDEO_EXTERNAL_URL_INVALID" });
    expect(fetcher).not.toHaveBeenCalled();
  });
});

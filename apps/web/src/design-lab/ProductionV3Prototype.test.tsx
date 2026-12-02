// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { readFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "../api.js";
import ProductionV3Prototype from "./ProductionV3Prototype.js";
import { navigationItems } from "../Navigation.js";
import { isProductionV3RouteEnabled, productionWorkspaceSearch, resolveApplicationRoute, resolveProductionWorkspaceMode } from "./route-gate.js";
import { LAYOUT_STORAGE_KEY } from "./workspace-layout.js";
import { draftStorageKey, readProductionDraft } from "./draft-store.js";

const apiMocks = vi.hoisted(() => ({ initialize: vi.fn(), close: vi.fn(), get: vi.fn(), preview: vi.fn(), recovered: vi.fn(), recoveredPreview: vi.fn(), models: vi.fn(), jobs: vi.fn(), shots: vi.fn(), preflight: vi.fn(), estimateShot: vi.fn(), createShot: vi.fn(), simulateShot: vi.fn(), submitReal: vi.fn(), getJob: vi.fn(), videoResultBlob: vi.fn(), collection: vi.fn() }));
vi.mock("../api.js", () => ({
  ApiError: class ApiError extends Error { constructor(message: string, readonly code: string, readonly status: number) { super(message); } },
  vertoriaApi: { initializeExistingSessionReadOnly: apiMocks.initialize, closeProject: apiMocks.close, get: apiMocks.get, getAssetPreviewBlob: apiMocks.preview, listRecoveredVisuals: apiMocks.recovered, getRecoveredVideoPreviewBlob: apiMocks.recoveredPreview, listEvoLinkVideoModels: apiMocks.models, listVideoJobs: apiMocks.jobs, listManualVideoShots: apiMocks.shots, getWritingCollection: apiMocks.collection, preflightVideoEstimate: apiMocks.preflight, estimateVideoShot: apiMocks.estimateShot, createManualVideoShot: apiMocks.createShot, simulateVideoShot: apiMocks.simulateShot, submitEvoLinkVideo: apiMocks.submitReal, getVideoJob: apiMocks.getJob, getVideoResultBlob: apiMocks.videoResultBlob },
  VertoriaApi: class { initializeExistingSessionReadOnly = apiMocks.initialize; closeProject = apiMocks.close; get = apiMocks.get; getAssetPreviewBlob = apiMocks.preview; listRecoveredVisuals = apiMocks.recovered; getRecoveredVisualPreviewBlob = apiMocks.recoveredPreview; listEvoLinkVideoModels = apiMocks.models; listVideoJobs = apiMocks.jobs; listManualVideoShots = apiMocks.shots; getWritingCollection = apiMocks.collection; preflightVideoEstimate = apiMocks.preflight; estimateVideoShot = apiMocks.estimateShot; createManualVideoShot = apiMocks.createShot; simulateVideoShot = apiMocks.simulateShot; submitEvoLinkVideo = apiMocks.submitReal; getVideoJob = apiMocks.getJob; getVideoResultBlob = apiMocks.videoResultBlob; },
}));
const session = { id: "existing-session", stableProjectId: "stable-existing-project", mode: "READ_ONLY" as const, metadata: { name: "Proyecto actual", format: "SDS" } };
const asset = { assetId: "asset-1", displayName: "Fotograma vertical", type: "REFERENCE", canonicalStatus: "HISTORICAL", localPath: null, previewPath: "preview/asset-1.jpg", aliases: ["Retrato"], referencePaths: [] };

const model = { id: "seedance-2.0-mini-image-to-video", name: "Seedance Mini", family: "Seedance", mode: "IMAGE_TO_VIDEO", startingRateUsd: 1, rateUnit: "second", duration: { min: 4, max: 8 }, resolutions: ["480p", "720p"], aspectRatios: ["9:16", "16:9"], maxImages: 2, maxVideos: 0, maxAudios: 0, capabilities: { imageToVideo: "VERIFIED", textToVideo: "UNAVAILABLE", referenceToVideo: "UNAVAILABLE", nativeAudio: "VERIFIED", audioReference: "UNAVAILABLE", lipSync: "UNCONFIRMED" }, generationAudioParameter: "generate_audio", submitReady: true } as const;
beforeEach(() => { window.localStorage.clear(); apiMocks.initialize.mockResolvedValue(undefined); apiMocks.close.mockResolvedValue(undefined); apiMocks.get.mockResolvedValue([]); apiMocks.preview.mockResolvedValue(new Blob(["preview"], { type: "image/jpeg" })); apiMocks.recovered.mockResolvedValue([]); apiMocks.recoveredPreview.mockResolvedValue(new Blob(["recovered"], { type: "image/png" })); apiMocks.models.mockResolvedValue([model]); apiMocks.jobs.mockResolvedValue([]); apiMocks.shots.mockResolvedValue([]); apiMocks.collection.mockResolvedValue({ schemaVersion: 1, revision: 0, works: [], nodes: [] }); apiMocks.preflight.mockResolvedValue({ estimate: { modelId: model.id, estimatedCostUsd: 0.16, currency: "USD", priceUnit: "second", pricingVersion: "test-v1", freshUntil: new Date(Date.now() + 60_000).toISOString(), pricingScope: "public_default", finalSettlementMayDiffer: true, warning: "Precio variable" }, referenceKinds: ["image"] }); apiMocks.estimateShot.mockResolvedValue({ shot: { shotId: "shot-saved-1" }, estimate: { estimateId: "estimate-mock-uuid-1", modelId: model.id, estimatedCostUsd: 0.16, currency: "USD", priceUnit: "second", pricingVersion: "test-v1", freshUntil: new Date(Date.now() + 60_000).toISOString(), pricingScope: "public_default", finalSettlementMayDiffer: true }, referenceKinds: ["image"] }); apiMocks.simulateShot.mockResolvedValue({ jobId: "job-sim-1", projectId: "existing-session", status: "SUCCEEDED", modelId: model.id, executionKind: "SIMULATION", createdAt: new Date().toISOString(), outputArtifacts: [{ artifactId: "art-1", kind: "VIDEO", localPath: ".studio/video-generation/results/job-sim-1.mp4" }] }); apiMocks.submitReal.mockResolvedValue({ jobId: "job-real-1", projectId: "existing-session", status: "SUCCEEDED", modelId: model.id, executionKind: "REAL", createdAt: new Date().toISOString(), outputArtifacts: [{ artifactId: "art-1", kind: "VIDEO", localPath: ".studio/video-generation/results/job-real-1.mp4" }] }); apiMocks.getJob.mockResolvedValue({ jobId: "job-real-1", projectId: "existing-session", status: "SUCCEEDED", modelId: model.id, executionKind: "REAL", createdAt: new Date().toISOString(), outputArtifacts: [{ artifactId: "art-1", kind: "VIDEO", localPath: ".studio/video-generation/results/job-real-1.mp4" }] }); apiMocks.videoResultBlob.mockResolvedValue(new Blob(["mp4-fixture-bytes"], { type: "video/mp4" })); vi.stubGlobal("IntersectionObserver", class { observe() {} disconnect() {} }); vi.stubGlobal("URL", { ...URL, createObjectURL: vi.fn(() => "blob:video-preview"), revokeObjectURL: vi.fn() }); });
afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.clearAllMocks(); });

describe("Production V3.2 read-only visual workspace", () => {
  it("shows the approved adaptation context and returns without creating a shot", () => {
    const onReturnToAdaptation = vi.fn();
    render(<ProductionV3Prototype adaptationHandoff={{ workId: "WORK_fixture", workTitle: "Obra de fixture", strategyId: "AS_fixture" }} onReturnToAdaptation={onReturnToAdaptation} />);

    expect(screen.getByText(/Continuación de Adaptación · Obra de fixture/)).toBeTruthy();
    expect(screen.getByText(/vincula primero una obra editorial desde Adaptación/i)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Volver a Adaptación" }));
    expect(onReturnToAdaptation).toHaveBeenCalledOnce();
    expect(apiMocks.createShot).not.toHaveBeenCalled();
  });

  it("keeps independent result states and restores only the selected preset", async () => {
    render(<ProductionV3Prototype />);
    const results = screen.getByRole("button", { name: /Shots y resultados/ });
    expect(results.getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(screen.getByRole("button", { name: /16:9/ }));
    expect(results.getAttribute("aria-expanded")).toBe("true");
    fireEvent.click(results);
    fireEvent.click(screen.getByRole("button", { name: /9:16/ }));
    expect(results.getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(screen.getByRole("button", { name: /16:9/ }));
    expect(results.getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(screen.getByRole("button", { name: "Restablecer distribución" }));
    expect(results.getAttribute("aria-expanded")).toBe("true");
    await waitFor(() => expect(JSON.parse(window.localStorage.getItem(LAYOUT_STORAGE_KEY) ?? "null")["16:9"].resultsOpen).toBe(true));
  });

  it("keeps source unchanged and the shot frame independent through all four aspect combinations", () => {
    const { container } = render(<ProductionV3Prototype />);
    const stage = () => container.querySelector(".pv3-viewer-stage") as HTMLElement;
    const image = () => within(screen.getByRole("region", { name: "Visor central" })).getByRole("img") as HTMLImageElement;
    fireEvent.click(screen.getByRole("button", { name: "Retrato violeta, DEMO_CHAR_01" }));
    const portrait = image().src;
    expect([stage().dataset.shotAspect, stage().dataset.resourceAspect]).toEqual(["9:16", "9:16"]);
    fireEvent.click(screen.getByRole("button", { name: /16:9/ }));
    expect([stage().dataset.shotAspect, stage().dataset.resourceAspect]).toEqual(["16:9", "9:16"]);
    expect(image().src).toBe(portrait);
    fireEvent.click(screen.getByRole("button", { name: "Luz de la ciudad, DEMO_FRAME_01" }));
    const landscape = image().src;
    expect([stage().dataset.shotAspect, stage().dataset.resourceAspect]).toEqual(["16:9", "16:9"]);
    fireEvent.click(screen.getByRole("button", { name: /9:16/ }));
    expect([stage().dataset.shotAspect, stage().dataset.resourceAspect]).toEqual(["9:16", "16:9"]);
    expect(image().src).toBe(landscape);
    expect(image().getAttribute("alt")).toContain("recurso completo");
  });

  it("uses only the exact development route with the explicit flag", () => {
    expect(isProductionV3RouteEnabled("/design-lab/production-v3", true, "true")).toBe(true);
    expect(isProductionV3RouteEnabled("/design-lab/production-v3", false, "true")).toBe(false);
    expect(isProductionV3RouteEnabled("/design-lab/production-v3", true, undefined)).toBe(false);
    expect(isProductionV3RouteEnabled("/design-lab/production-v3/other", true, "true")).toBe(false);
    expect(isProductionV3RouteEnabled("/", true, "true")).toBe(false);
    expect(resolveApplicationRoute("/design-lab/production-v3", true, "true")).toBe("production-v3");
    expect(resolveApplicationRoute("/design-lab/production-v3", false, "true")).toBe("design-lab-unavailable");
    expect(resolveApplicationRoute("/design-lab/production-v3", true, undefined)).toBe("design-lab-unavailable");
    expect(resolveApplicationRoute("/", false, undefined)).toBe("app");
  });

  it("makes V3 the normal production view and provides a stable reversible V2 query route", () => {
    expect(resolveProductionWorkspaceMode("")).toBe("v3");
    expect(resolveProductionWorkspaceMode("?production=v2")).toBe("v2");
    expect(resolveProductionWorkspaceMode("?production=other")).toBe("v3");
    expect(productionWorkspaceSearch("?keep=1", "v2")).toBe("?keep=1&production=v2");
    expect(productionWorkspaceSearch("?keep=1&production=v2", "v3")).toBe("?keep=1");
  });

  it("embeds the shared V3 workspace into an existing project without opening a second session", async () => {
    apiMocks.get.mockResolvedValue([]);
    const { container } = render(<ProductionV3Prototype embedded managedSession={session}/>);
    await waitFor(() => expect(apiMocks.get).toHaveBeenCalledWith("/api/v1/projects/existing-session/assets"));
    expect(apiMocks.initialize).not.toHaveBeenCalled();
    expect(container.querySelector(".pv3-root.is-embedded")?.getAttribute("data-mode")).toBe("PROJECT");
    expect(screen.queryByRole("button", { name: "Cambiar proyecto" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Fuente de recursos" })).toBeNull();
  });

  it("offers project actions in expanded and collapsed sidebar and closes only the session before returning to the existing launcher", async () => {
    apiMocks.initialize.mockResolvedValue(session);
    const returnToLauncher = vi.fn();
    render(<ProductionV3Prototype onReturnToLauncher={returnToLauncher}/>);
    fireEvent.click(await screen.findByRole("button", { name: "Proyecto" }));
    fireEvent.click(screen.getByRole("button", { name: "Expandir sidebar" }));
    expect(screen.getByText("Proyecto actual", { selector: ".pv3-project-menu-copy strong" })).toBeTruthy();
    const summary = document.querySelector(".pv3-project-menu summary") as HTMLElement;
    summary.focus(); fireEvent.keyDown(summary, { key: "Enter" });
    fireEvent.click(summary);
    fireEvent.click(screen.getByRole("button", { name: "Cerrar proyecto" }));
    await waitFor(() => expect(apiMocks.close).toHaveBeenCalledOnce());
    expect(returnToLauncher).toHaveBeenCalledOnce();
    expect((document.querySelector(".pv3-project-menu summary") as HTMLElement).getAttribute("aria-label")).toContain("sin sesión activa");
  });

  it("saves temporary project changes before exit without a native confirmation", async () => {
    apiMocks.initialize.mockResolvedValue(session); apiMocks.get.mockResolvedValue([{ ...asset, canonicalStatus: "ACTIVE_REFERENCE" }]);
    const nativeConfirm = vi.fn(() => false); vi.stubGlobal("confirm", nativeConfirm);
    const returnToLauncher = vi.fn();
    render(<ProductionV3Prototype onReturnToLauncher={returnToLauncher}/>);
    fireEvent.click(await screen.findByRole("button", { name: "Proyecto" }));
    fireEvent.click(await screen.findByRole("button", { name: "Fotograma vertical, asset-1" }));
    fireEvent.click(await screen.findByRole("button", { name: "Expandir sidebar" }));
    fireEvent.click(document.querySelector(".pv3-project-menu summary") as HTMLElement);
    fireEvent.click(screen.getByRole("button", { name: "Cambiar proyecto" }));
    await waitFor(() => expect(apiMocks.close).toHaveBeenCalledOnce());
    expect(nativeConfirm).not.toHaveBeenCalled();
    expect(returnToLauncher).toHaveBeenCalledOnce();
    expect(readProductionDraft(window.localStorage, session.stableProjectId)?.selectedAssetId).toBe("asset-1");
  });

  it("autosaves references and compatible model parameters by stable project ID", async () => {
    const secondAsset = { ...asset, assetId: "asset-2", displayName: "Referencia horizontal", aliases: ["marco lateral"], canonicalStatus: "ACTIVE_REFERENCE" };
    apiMocks.initialize.mockResolvedValue(session); apiMocks.get.mockResolvedValue([{ ...asset, canonicalStatus: "ACTIVE_REFERENCE" }, secondAsset]);
    render(<ProductionV3Prototype/>); fireEvent.click(await screen.findByRole("button", { name: "Proyecto" })); await screen.findByText("Sin cambios locales");
    fireEvent.click(await screen.findByRole("button", { name: "Fotograma vertical, asset-1" }));
    fireEvent.change(screen.getByRole("textbox", { name: "Prompt de movimiento" }), { target: { value: "Movimiento con referencia" } });
    fireEvent.change(screen.getByRole("combobox", { name: "Duración" }), { target: { value: "8" } });
    fireEvent.change(screen.getByRole("combobox", { name: "Resolución" }), { target: { value: "720p" } });
    fireEvent.click(screen.getByRole("button", { name: /Referencias/ }));
    const referenceDialog = within(screen.getByRole("dialog", { name: "Explorador de referencias" }));
    fireEvent.change(referenceDialog.getByRole("textbox", { name: "Buscar referencias por nombre, ID, alias o archivo" }), { target: { value: "marco lateral" } });
    const referenceCard = await referenceDialog.findByRole("button", { name: /Referencia horizontal/ }); fireEvent.click(referenceCard); expect(referenceCard.getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(screen.getByRole("button", { name: "Listo" }));
    expect(document.querySelectorAll(".pv3-ref-chip")).toHaveLength(1);
    await waitFor(() => expect(readProductionDraft(window.localStorage, session.stableProjectId)?.referenceAssetIds).toEqual(["asset-2"]), { timeout: 3000 });
    const saved = readProductionDraft(window.localStorage, session.stableProjectId);
    expect(saved?.prompt).toBe("Movimiento con referencia");
    expect(saved?.config).toMatchObject({ providerId: "evolink", modelId: model.id, duration: 8, quality: "720p", aspectRatio: "9:16", generateAudio: true });
  });

  it("reopens a full reference selector, replaces one item, removes one item, and restores the draft", async () => {
    const referenceModel = { ...model, maxImages: 3 };
    const referenceA = { ...asset, assetId: "asset-ref-a", displayName: "Referencia A", localPath: "references/a.jpg", previewPath: "references/a.jpg" };
    const referenceB = { ...asset, assetId: "asset-ref-b", displayName: "Referencia B", localPath: "references/b.jpg", previewPath: "references/b.jpg" };
    const referenceC = { ...asset, assetId: "asset-ref-c", displayName: "Referencia C", localPath: "references/c.jpg", previewPath: "references/c.jpg" };
    apiMocks.initialize.mockResolvedValue(session); apiMocks.get.mockResolvedValue([asset, referenceA, referenceB, referenceC]); apiMocks.models.mockResolvedValue([referenceModel]);
    const rendered = render(<ProductionV3Prototype/>);
    fireEvent.click(await screen.findByRole("button", { name: "Proyecto" }));
    fireEvent.click(await screen.findByRole("button", { name: "Fotograma vertical, asset-1" }));
    const open = () => fireEvent.click(screen.getByRole("button", { name: /Agregar referencias|Gestionar referencias/ }));
    open();
    let explorer = within(screen.getByRole("dialog", { name: "Explorador de referencias" }));
    fireEvent.click(explorer.getByRole("button", { name: /Referencia A/ }));
    fireEvent.click(explorer.getByRole("button", { name: /Referencia B/ }));
    fireEvent.click(screen.getByRole("button", { name: "Listo" }));
    expect(screen.getByRole("button", { name: "Gestionar referencias" }).getAttribute("disabled")).toBeNull();

    open();
    explorer = within(screen.getByRole("dialog", { name: "Explorador de referencias" }));
    expect(explorer.getByRole("button", { name: /Referencia A/ }).getAttribute("aria-pressed")).toBe("true");
    expect(explorer.getByRole("button", { name: /Referencia B/ }).getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(explorer.getAllByRole("button", { name: "Sustituir…" })[0]!);
    fireEvent.click(explorer.getByRole("button", { name: /Referencia C/ }));
    expect(explorer.getByRole("button", { name: /Referencia A/ }).getAttribute("aria-pressed")).toBe("false");
    expect(explorer.getByRole("button", { name: /Referencia B/ }).getAttribute("aria-pressed")).toBe("true");
    expect(explorer.getByRole("button", { name: /Referencia C/ }).getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(screen.getByRole("button", { name: "Listo" }));
    fireEvent.click(screen.getByRole("button", { name: "Quitar referencia Referencia B" }));
    await waitFor(() => expect(readProductionDraft(window.localStorage, session.stableProjectId)?.referenceAssetIds).toEqual(["asset-ref-c"]), { timeout: 3000 });

    rendered.unmount();
    render(<ProductionV3Prototype/>);
    fireEvent.click(await screen.findByRole("button", { name: "Proyecto" }));
    expect(await screen.findByRole("button", { name: "Fotograma vertical, asset-1" })).toBeTruthy();
    expect(await screen.findByRole("button", { name: /Gestionar referencias|Agregar referencias/ })).toBeTruthy();
    open();
    explorer = within(screen.getByRole("dialog", { name: "Explorador de referencias" }));
    expect(explorer.getByRole("button", { name: /Referencia C/ }).getAttribute("aria-pressed")).toBe("true");
    expect(explorer.getByRole("button", { name: /Referencia A/ }).getAttribute("aria-pressed")).toBe("false");
  });

  it("allows opening and managing references in DEMO mode without disabled blocking", async () => {
    render(<ProductionV3Prototype />);
    const openBtn = screen.getByRole("button", { name: "＋ Agregar referencias" });
    expect(openBtn.getAttribute("disabled")).toBeNull();
    fireEvent.click(openBtn);
    const explorer = within(screen.getByRole("dialog", { name: "Explorador de referencias" }));
    fireEvent.click(explorer.getByRole("button", { name: /Retrato violeta/ }));
    fireEvent.click(screen.getByRole("button", { name: "Listo" }));
    const manageBtn = screen.getByRole("button", { name: "Gestionar referencias" });
    expect(manageBtn.getAttribute("disabled")).toBeNull();
    fireEvent.click(manageBtn);
    expect(screen.getByRole("dialog", { name: "Explorador de referencias" })).toBeTruthy();
  });

  it("restores the current project's selection and prompt but drops references missing from its catalog", async () => {
    apiMocks.initialize.mockResolvedValue(session); apiMocks.get.mockResolvedValue([{ ...asset, canonicalStatus: "ACTIVE_REFERENCE" }]);
    window.localStorage.setItem(draftStorageKey(session.stableProjectId), JSON.stringify({ schemaVersion: 1, projectId: session.stableProjectId, updatedAt: new Date().toISOString(), selectedAssetId: asset.assetId, referenceAssetIds: ["asset-no-longer-present"], prompt: "Restored prompt", config: { providerId: "evolink", modelId: model.id, duration: 4, quality: "720p", aspectRatio: "16:9", generateAudio: false }, estimate: { estimatedCostUsd: 0.01 } }));
    render(<ProductionV3Prototype/>);
    fireEvent.click(await screen.findByRole("button", { name: "Proyecto" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "Fotograma vertical, asset-1" }).getAttribute("aria-pressed")).toBe("true"));
    expect((await screen.findByRole("textbox", { name: "Prompt de movimiento" }) as HTMLTextAreaElement).value).toBe("Restored prompt");
    expect(screen.getByRole("alert").textContent).toContain("asset-no-longer-present");
    expect(screen.queryByText(/USD \$0\.0100/)).toBeNull();
    expect(apiMocks.preflight).not.toHaveBeenCalled();
  });

  it("discards only the active project's draft", async () => {
    apiMocks.initialize.mockResolvedValue(session);
    const activeDraft = { schemaVersion: 1, projectId: session.stableProjectId, updatedAt: new Date().toISOString(), selectedAssetId: null, referenceAssetIds: [], prompt: "Prompt", config: { providerId: "evolink", modelId: model.id, duration: 4, quality: "720p", aspectRatio: "9:16", generateAudio: false } };
    window.localStorage.setItem(draftStorageKey(session.stableProjectId), JSON.stringify(activeDraft)); window.localStorage.setItem(draftStorageKey("other-session"), "unmodified");
    render(<ProductionV3Prototype/>); fireEvent.click(await screen.findByRole("button", { name: "Proyecto" }));
    fireEvent.click(await screen.findByRole("button", { name: "Descartar borrador" }));
    expect(window.localStorage.getItem(draftStorageKey(session.stableProjectId))).toBeNull();
    expect(window.localStorage.getItem(draftStorageKey("other-session"))).toBe("unmodified");
    expect((screen.getByRole("textbox", { name: "Prompt de movimiento" }) as HTMLTextAreaElement).value).toBe("");
  });

  it("shows an in-app storage failure dialog instead of losing unsaved work silently", async () => {
    apiMocks.initialize.mockResolvedValue(session);
    const originalSetItem = Storage.prototype.setItem;
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(function (this: Storage, key: string, value: string) { if (key.startsWith("vertoria.production-v3.draft.")) throw new Error("quota"); return originalSetItem.call(this, key, value); });
    render(<ProductionV3Prototype/>); fireEvent.click(await screen.findByRole("button", { name: "Proyecto" }));
    fireEvent.change(await screen.findByRole("textbox", { name: "Prompt de movimiento" }), { target: { value: "Unsaved" } });
    await waitFor(() => expect(screen.getByText("No se pudo guardar el borrador")).toBeTruthy(), { timeout: 2500 });
    fireEvent.click(screen.getByRole("button", { name: "Expandir sidebar" })); fireEvent.click(document.querySelector(".pv3-project-menu summary") as HTMLElement); fireEvent.click(screen.getByRole("button", { name: "Cerrar proyecto" }));
    expect(screen.getByRole("dialog", { name: "No se pudo guardar el borrador" })).toBeTruthy(); expect(apiMocks.close).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Volver al workspace" })); expect(screen.queryByRole("dialog")).toBeNull();
    fireEvent.click(document.querySelector(".pv3-project-menu summary") as HTMLElement); fireEvent.click(screen.getByRole("button", { name: "Cerrar proyecto" }));
    fireEvent.click(screen.getByRole("button", { name: "Salir y descartar cambios no guardados" }));
    await waitFor(() => expect(apiMocks.close).toHaveBeenCalledOnce());
    vi.restoreAllMocks();
  });

  it("clears project-scoped preview and prompt state after a saved project change", async () => {
    apiMocks.initialize.mockResolvedValue(session); apiMocks.get.mockResolvedValue([{ ...asset, canonicalStatus: "ACTIVE_REFERENCE" }]);
    vi.stubGlobal("confirm", vi.fn(() => true));
    const returnToLauncher = vi.fn();
    const { container } = render(<ProductionV3Prototype onReturnToLauncher={returnToLauncher}/>);
    fireEvent.click(await screen.findByRole("button", { name: "Proyecto" }));
    fireEvent.click(await screen.findByRole("button", { name: "Fotograma vertical, asset-1" }));
    fireEvent.change(screen.getByRole("textbox", { name: "Prompt de movimiento" }), { target: { value: "Movimiento temporal" } });
    fireEvent.click(screen.getByRole("button", { name: "Expandir sidebar" }));
    fireEvent.click(document.querySelector(".pv3-project-menu summary") as HTMLElement);
    fireEvent.click(screen.getByRole("button", { name: "Cambiar proyecto" }));
    await waitFor(() => expect(returnToLauncher).toHaveBeenCalledOnce());
    expect(apiMocks.close).toHaveBeenCalledOnce();
    expect(container.querySelector(".pv3-root")?.getAttribute("data-mode")).toBe("DEMO");
    expect((screen.getByRole("textbox", { name: "Prompt de movimiento" }) as HTMLTextAreaElement).value).toBe("");
    expect(within(screen.getByRole("region", { name: "Visor central" })).queryByRole("img")).toBeNull();
    expect(screen.getByText("Sin fotograma seleccionado")).toBeTruthy();
  });

  it("removes the decorative top-right V avatar and keeps an identified DEMO badge", () => {
    const { container } = render(<ProductionV3Prototype/>);
    expect(container.querySelector(".pv3-avatar")).toBeNull();
    expect(container.querySelectorAll(".pv3-badge").length).toBeGreaterThan(0);
  });

  it("keeps keyboard labels, selected state, filters and reference behavior in DEMO without writes", () => {
    const fetchMock = vi.fn(); vi.stubGlobal("fetch", fetchMock);
    const { container } = render(<ProductionV3Prototype />);
    expect(screen.getByText("Selecciona un fotograma")).toBeTruthy();
    const navigation = screen.getByRole("navigation", { name: "Secciones del proyecto" });
    const navItem = within(navigation).getByRole("note", { name: "Canon · DEMO" });
    expect(within(navigation).getAllByRole("note")).toHaveLength(navigationItems.length);
    expect(navItem.getAttribute("tabindex")).toBe("0");
    expect(navItem.getAttribute("data-tooltip")).toBe("Canon");
    expect(within(navigation).queryByRole("note", { name: /Episodios/ })).toBeNull();
    const production = within(navigation).getByRole("note", { name: "Producción · DEMO" });
    expect(production.getAttribute("aria-current")).toBe("page");
    expect(production.querySelector("svg")).toBeTruthy();
    expect(container.querySelector(".pv3-sidebar-foot .pv3-local-dot")).toBeNull();
    expect(container.querySelector(".pv3-topbar-right .pv3-local-dot")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Expandir sidebar" }));
    expect(within(navigation).getByText("Producción")).toBeTruthy();
    expect(production.querySelector("svg")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Contraer sidebar" }));
    expect(production.querySelector("svg")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Expandir sidebar" }));
    fireEvent.click(screen.getByRole("button", { name: /16:9/ }));
    const selected = screen.getByRole("button", { name: "Luz de la ciudad, DEMO_FRAME_01" });
    fireEvent.click(selected); expect(selected.getAttribute("aria-pressed")).toBe("true");
    fireEvent.change(screen.getByRole("combobox", { name: "Filtrar tipo de recurso" }), { target: { value: "PERSONAJE" } });
    fireEvent.change(screen.getByRole("textbox", { name: "Buscar recursos visuales" }), { target: { value: "no existe" } });
    expect(screen.getByText(/Sin recursos coincidentes/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Abrir explorador de referencias" }));
    expect(screen.getByRole("dialog", { name: "Explorador de referencias" })).toBeTruthy();
    fireEvent.keyDown(window, { key: "Escape" }); expect(screen.queryByRole("dialog")).toBeNull();
    expect(container.querySelector(".pv3-action-bar")).toBeTruthy(); expect(fetchMock).not.toHaveBeenCalled();
  });

  it("loads the existing project's catalog read-only and keeps historical items explicit", async () => {
    apiMocks.initialize.mockResolvedValue(session); apiMocks.get.mockResolvedValue([asset]);
    vi.stubGlobal("URL", { ...URL, createObjectURL: vi.fn(() => "blob:preview"), revokeObjectURL: vi.fn() });
    render(<ProductionV3Prototype />);
    fireEvent.click(await screen.findByRole("button", { name: "Proyecto" }));
    const card = await screen.findByRole("button", { name: "Fotograma vertical, asset-1" });
    expect(card.textContent).toContain("HISTORICAL"); fireEvent.click(screen.getByRole("button", { name: "Expandir sidebar" })); expect(document.querySelector(".pv3-project-menu-copy small")).toBeTruthy();
    fireEvent.click(card); expect(screen.getByText(/Shot 9:16 · Recurso/)).toBeTruthy();
    const viewerImage = await within(screen.getByRole("region", { name: "Visor central" })).findByRole("img") as HTMLImageElement;
    Object.defineProperties(viewerImage, { naturalWidth: { value: 1024 }, naturalHeight: { value: 1536 } });
    fireEvent.load(viewerImage);
    expect(document.querySelector(".pv3-viewer-stage")?.getAttribute("data-resource-aspect")).toBe("2:3");
    expect(apiMocks.get).toHaveBeenCalledWith("/api/v1/projects/existing-session/assets");
    expect(apiMocks.preview).toHaveBeenCalledWith("existing-session", "asset-1");
    expect(document.querySelector<HTMLButtonElement>(".pv3-action-bar button")?.disabled).toBe(true);
  });

  it("enables only a read-only preflight for an available approved PROJECT asset", async () => {
    apiMocks.initialize.mockResolvedValue(session); apiMocks.get.mockResolvedValue([{ ...asset, canonicalStatus: "ACTIVE_REFERENCE" }]);
    render(<ProductionV3Prototype />);
    fireEvent.click(await screen.findByRole("button", { name: "Proyecto" }));
    fireEvent.click(await screen.findByRole("button", { name: "Fotograma vertical, asset-1" }));
    fireEvent.change(screen.getByRole("textbox", { name: "Prompt de movimiento" }), { target: { value: "Desplazamiento de cámara suave" } });
    const action = await screen.findByRole("button", { name: "Consultar estimación · preflight" });
    await waitFor(() => expect(action.hasAttribute("disabled")).toBe(false));
    fireEvent.click(action);
    await waitFor(() => expect(apiMocks.preflight).toHaveBeenCalledWith("existing-session", expect.objectContaining({ prompt: "Desplazamiento de cámara suave", modelId: model.id, referenceAssetIds: ["asset-1"], parameters: expect.objectContaining({ aspectRatio: "9:16" }) })));
    expect(await screen.findByText(/USD \$0\.1600/)).toBeTruthy();
    expect(screen.getByText(/Resumen temporal del preflight/)).toBeTruthy();
    expect(apiMocks.jobs).toHaveBeenCalledWith("existing-session");
  });

  it("shows a historical asset and permits an explicitly selected verified inventory alternative in preflight", async () => {
    apiMocks.initialize.mockResolvedValue(session); apiMocks.get.mockResolvedValue([{ ...asset, previewPath: null, localPath: null }, { ...asset, assetId: "historical-2", displayName: "Segundo hist?rico", previewPath: null, localPath: null }]);
    apiMocks.recovered.mockResolvedValue([
      { assetId: asset.assetId, displayName: asset.displayName, type: asset.type, status: "HISTORICAL", path: "inventory/verified.png", sha256: "a".repeat(64), provenance: "MIGRATION_INVENTORY", hashRelation: "DIFFERS_FROM_REGISTERED_SOURCE", available: true, aliases: [] },
      { assetId: "historical-2", displayName: "Segundo histórico", type: asset.type, status: "HISTORICAL", path: "inventory/second.png", sha256: "b".repeat(64), provenance: "MIGRATION_INVENTORY", hashRelation: "NO_REGISTERED_SOURCE_HASH", available: true, aliases: [] },
    ]);
    render(<ProductionV3Prototype />);
    fireEvent.click(await screen.findByRole("button", { name: "Proyecto" }));
    fireEvent.click(await screen.findByRole("button", { name: "Fotograma vertical, asset-1" }));
    const image = await within(screen.getByRole("region", { name: "Visor central" })).findByRole("img") as HTMLImageElement;
    expect(image.getAttribute("alt")).toContain("recurso completo");
    expect(apiMocks.preview).toHaveBeenCalledWith(session.id, asset.assetId);
    expect(document.querySelector(".pv3-selected-frame small")?.textContent).toContain("HISTORICAL");
    await waitFor(() => expect(document.querySelector(".pv3-selected-frame img")).toBeTruthy());
    fireEvent.click(await screen.findByRole("button", { name: "Elegir este archivo" }));
    fireEvent.change(screen.getByRole("textbox", { name: "Prompt de movimiento" }), { target: { value: "Movimiento suave" } });
    const preflight = await screen.findByRole("button", { name: "Consultar estimación · preflight" });
    await waitFor(() => expect(preflight.hasAttribute("disabled")).toBe(false));
    fireEvent.click(preflight);
    await waitFor(() => expect(apiMocks.preflight).toHaveBeenCalledWith(session.id, expect.objectContaining({ referenceAssetIds: [asset.assetId], referenceFiles: [{ assetId: asset.assetId, path: "inventory/verified.png", sha256: "a".repeat(64) }] })));
    fireEvent.click(screen.getByRole("button", { name: "Abrir explorador de referencias" }));
    fireEvent.change(screen.getByRole("textbox", { name: "Buscar referencias por nombre, ID, alias o archivo" }), { target: { value: "historical-2" } });
    await waitFor(() => expect(document.querySelector(".pv3-explorer-card img")).toBeTruthy());
    const historicalReference = await screen.findByRole("button", { name: /Segundo hist.rico.*Agregar al borrador/ });
    fireEvent.click(historicalReference);
    expect(historicalReference.getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(screen.getByRole("button", { name: "Listo" }));
    const secondChoice = await screen.findByRole("button", { name: "Elegir este archivo" });
    fireEvent.click(secondChoice);
    await waitFor(() => expect(preflight.hasAttribute("disabled")).toBe(false));
    fireEvent.click(preflight);
    await waitFor(() => expect(apiMocks.preflight).toHaveBeenLastCalledWith(session.id, expect.objectContaining({
      referenceAssetIds: [asset.assetId, "historical-2"],
      referenceFiles: [
        { assetId: asset.assetId, path: "inventory/verified.png", sha256: "a".repeat(64) },
        { assetId: "historical-2", path: "inventory/second.png", sha256: "b".repeat(64) },
      ],
    })));
  });

  it("reports a genuinely unavailable file and never keeps the previous resource preview", async () => {
    const missing = { ...asset, assetId: "asset-missing", displayName: "Recurso ausente", previewPath: null, localPath: null };
    apiMocks.initialize.mockResolvedValue(session); apiMocks.get.mockResolvedValue([asset, missing]);
    apiMocks.preview.mockImplementation((_sessionId: string, id: string) => id === missing.assetId ? Promise.reject(new ApiError("Missing", "MEDIA_NOT_FOUND", 404)) : Promise.resolve(new Blob(["preview"], { type: "image/jpeg" })));
    render(<ProductionV3Prototype />);
    fireEvent.click(await screen.findByRole("button", { name: "Proyecto" }));
    fireEvent.click(await screen.findByRole("button", { name: "Fotograma vertical, asset-1" }));
    await within(screen.getByRole("region", { name: "Visor central" })).findByRole("img");
    fireEvent.click(await screen.findByRole("button", { name: "Recurso ausente, asset-missing" }));
    expect(await within(screen.getByRole("region", { name: "Visor central" })).findByText("Archivo no localizado")).toBeTruthy();
    expect(within(screen.getByRole("region", { name: "Visor central" })).queryByRole("img")).toBeNull();
  });

  it("reports media read errors separately from missing files", async () => {
    apiMocks.initialize.mockResolvedValue(session); apiMocks.get.mockResolvedValue([asset]);
    apiMocks.preview.mockRejectedValue(new ApiError("Read failed", "MEDIA_READ_FAILED", 500));
    render(<ProductionV3Prototype />);
    fireEvent.click(await screen.findByRole("button", { name: "Proyecto" }));
    fireEvent.click(await screen.findByRole("button", { name: "Fotograma vertical, asset-1" }));
    expect(await within(screen.getByRole("region", { name: "Visor central" })).findByText("Error de lectura")).toBeTruthy();
  });

  it("reports recovery inventory read failures without labeling the file missing", async () => {
    const noRegisteredPreview = { ...asset, previewPath: null, localPath: null };
    apiMocks.initialize.mockResolvedValue(session); apiMocks.get.mockResolvedValue([noRegisteredPreview]);
    apiMocks.recovered.mockRejectedValue(new ApiError("Inventory read failed", "PROJECT_READ_FAILED", 500));
    apiMocks.preview.mockRejectedValue(new ApiError("Inventory read failed", "PROJECT_READ_FAILED", 500));
    render(<ProductionV3Prototype />);
    fireEvent.click(await screen.findByRole("button", { name: "Proyecto" }));
    fireEvent.click(await screen.findByRole("button", { name: "Fotograma vertical, asset-1" }));
    expect(await within(screen.getByRole("region", { name: "Visor central" })).findByText("No se pudo cargar la vista previa")).toBeTruthy();
    expect(within(screen.getByRole("region", { name: "Visor central" })).queryByText("Archivo no localizado")).toBeNull();
  });

  it("keeps library cards at their minimum width using the resizable panel's container width", async () => {
    const css = await readFile(resolve(dirname(fileURLToPath(import.meta.url)), "production-v3d.css"), "utf8");
    expect(css).toContain("repeat(auto-fill, minmax(min(100%, 148px), 1fr))");
    expect(css).toContain("aspect-ratio: 4 / 3");
    expect(css).not.toContain(".pv3-resource-grid{grid-template-columns:repeat(2");
  });

  it("distinguishes no session, empty catalog, and catalog errors without selecting assets", async () => {
    render(<ProductionV3Prototype />);
    fireEvent.click(screen.getByRole("button", { name: "Proyecto" }));
    expect(await screen.findByText(/No hay una sesión abierta/)).toBeTruthy();
    cleanup(); apiMocks.initialize.mockResolvedValue(session); apiMocks.get.mockResolvedValue([]);
    render(<ProductionV3Prototype />); fireEvent.click(screen.getByRole("button", { name: "Proyecto" }));
    expect(await screen.findByText("Este proyecto no tiene recursos visuales registrados.")).toBeTruthy();
    cleanup(); apiMocks.get.mockRejectedValue(new Error("Catálogo inaccesible"));
    render(<ProductionV3Prototype />); fireEvent.click(screen.getByRole("button", { name: "Proyecto" }));
    expect(await screen.findByRole("alert")).toBeTruthy();
  });

  it("disables saving shots in READ_ONLY mode and explains the restriction", async () => {
    apiMocks.initialize.mockResolvedValue(session);
    apiMocks.get.mockResolvedValue([asset]);
    render(<ProductionV3Prototype />);
    fireEvent.click(await screen.findByRole("button", { name: "Proyecto" }));
    fireEvent.click(await screen.findByRole("button", { name: "Fotograma vertical, asset-1" }));
    const saveButton = screen.getByRole("button", { name: "Guardar shot" }) as HTMLButtonElement;
    expect(saveButton.disabled).toBe(true);
    expect(screen.getByText(/Modo solo lectura: para guardar formalmente se requiere Lectura y escritura/)).toBeTruthy();
  });

  it("saves a shot in READ_WRITE mode and updates shot status", async () => {
    const rwSession = { ...session, mode: "READ_WRITE" as const };
    apiMocks.initialize.mockResolvedValue(rwSession);
    apiMocks.get.mockResolvedValue([asset]);
    apiMocks.createShot.mockResolvedValue({
      shotId: "shot-abc-123",
      name: "Fotograma vertical",
      prompt: "Un personaje mirando hacia el horizonte",
      referenceAssetId: "asset-1",
      durationSeconds: 4,
      aspectRatio: "9:16",
      createdAt: new Date().toISOString(),
    });
    render(<ProductionV3Prototype />);
    fireEvent.click(await screen.findByRole("button", { name: "Proyecto" }));
    fireEvent.click(await screen.findByRole("button", { name: "Fotograma vertical, asset-1" }));
    const promptInput = screen.getByPlaceholderText("Describe movimiento, cámara y atmósfera…");
    fireEvent.change(promptInput, { target: { value: "Un personaje mirando hacia el horizonte" } });
    const saveButton = screen.getByRole("button", { name: "Guardar shot" }) as HTMLButtonElement;
    await waitFor(() => expect(saveButton.disabled).toBe(false));
    fireEvent.click(saveButton);
    expect(await screen.findByText(/Shot guardado: shot-abc/)).toBeTruthy();
    expect(apiMocks.createShot).toHaveBeenCalledWith(
      "existing-session",
      expect.objectContaining({
        referenceAssetId: "asset-1",
        prompt: "Un personaje mirando hacia el horizonte",
      })
    );
  });

  it("loads a saved shot from 'Shots y resultados' into the inspector", async () => {
    const savedShot = {
      shotId: "shot-xyz-789",
      name: "Toma cinematográfica",
      prompt: "Luz cenital sobre el actor",
      referenceAssetId: "asset-1",
      durationSeconds: 6,
      aspectRatio: "9:16",
      modelId: "seedance-2.0-mini-image-to-video",
      createdAt: new Date().toISOString(),
    };
    apiMocks.initialize.mockResolvedValue(session);
    apiMocks.get.mockResolvedValue([asset]);
    apiMocks.shots.mockResolvedValue([savedShot]);
    render(<ProductionV3Prototype />);
    fireEvent.click(await screen.findByRole("button", { name: "Proyecto" }));
    const resultsToggle = screen.getByRole("button", { name: /Shots y resultados/ });
    fireEvent.click(resultsToggle);
    const loadBtn = await screen.findByRole("button", { name: "Cargar" });
    fireEvent.click(loadBtn);
    const promptArea = screen.getByPlaceholderText("Describe movimiento, cámara y atmósfera…") as HTMLTextAreaElement;
    expect(promptArea.value).toBe("Luz cenital sobre el actor");
    expect(screen.getByText(/shot shot-xyz/)).toBeTruthy();
  });

  it("prompts confirmation before loading a saved shot when local draft is modified", async () => {
    const savedShot = {
      shotId: "shot-saved-999",
      name: "Toma guardada",
      prompt: "Prompt del shot guardado",
      referenceAssetId: "asset-1",
      durationSeconds: 5,
      aspectRatio: "9:16",
      createdAt: new Date().toISOString(),
    };
    apiMocks.initialize.mockResolvedValue(session);
    apiMocks.get.mockResolvedValue([asset]);
    apiMocks.shots.mockResolvedValue([savedShot]);
    render(<ProductionV3Prototype />);
    fireEvent.click(await screen.findByRole("button", { name: "Proyecto" }));
    fireEvent.click(await screen.findByRole("button", { name: "Fotograma vertical, asset-1" }));
    const promptInput = screen.getByPlaceholderText("Describe movimiento, cámara y atmósfera…");
    fireEvent.change(promptInput, { target: { value: "Borrador modificado sin guardar" } });

    const resultsToggle = screen.getByRole("button", { name: /Shots y resultados/ });
    fireEvent.click(resultsToggle);
    const loadBtn = await screen.findByRole("button", { name: "Cargar" });
    fireEvent.click(loadBtn);

    // Confirmation dialog appears
    expect(screen.getByRole("heading", { name: "¿Reemplazar borrador actual?" })).toBeTruthy();
    expect(screen.getByText(/Tienes cambios locales sin guardar en el inspector/)).toBeTruthy();

    // Cancel preserves draft
    fireEvent.click(screen.getByRole("button", { name: "Cancelar" }));
    expect((screen.getByPlaceholderText("Describe movimiento, cámara y atmósfera…") as HTMLTextAreaElement).value).toBe("Borrador modificado sin guardar");

    // Click load again and confirm
    fireEvent.click(loadBtn);
    fireEvent.click(screen.getByRole("button", { name: "Cargar y reemplazar" }));
    expect((screen.getByPlaceholderText("Describe movimiento, cámara y atmósfera…") as HTMLTextAreaElement).value).toBe("Prompt del shot guardado");
  });

  it("blocks video generation in READ_ONLY session and when no saved shot is loaded", async () => {
    apiMocks.get.mockResolvedValue([asset]);
    apiMocks.shots.mockResolvedValue([{
      shotId: "shot-saved-1",
      name: "Shot vertical guardado",
      prompt: "Prompt del shot guardado",
      referenceAssetId: "asset-1",
      aspectRatio: "9:16",
      modelId: model.id,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    }]);

    render(<ProductionV3Prototype managedSession={session} />);
    await waitFor(() => expect(screen.getByRole("button", { name: "Fotograma vertical, asset-1" })).toBeTruthy());

    // Without loaded shot, both buttons are disabled
    const simBtn = screen.getByRole("button", { name: "Generar con simulación" }) as HTMLButtonElement;
    expect(simBtn.disabled).toBe(true);
    expect(simBtn.title).toContain("solo lectura");

    const realBtn = screen.getByRole("button", { name: "Generar video con EvoLink" }) as HTMLButtonElement;
    expect(realBtn.disabled).toBe(true);
    expect(realBtn.title).toContain("solo lectura");
  });

  it("opens confirmation dialog with preflight cost and simulation notice, runs simulation and displays MP4 in viewer", async () => {
    const rwSession = { ...session, mode: "READ_WRITE" as const };
    apiMocks.get.mockResolvedValue([asset]);
    apiMocks.shots.mockResolvedValue([{
      shotId: "shot-saved-1",
      name: "Shot vertical guardado",
      prompt: "Prompt del shot guardado",
      referenceAssetId: "asset-1",
      aspectRatio: "9:16",
      modelId: model.id,
      durationSeconds: 4,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    }]);

    render(<ProductionV3Prototype managedSession={rwSession} />);
    await waitFor(() => expect(screen.getByRole("button", { name: "Fotograma vertical, asset-1" })).toBeTruthy());

    // Open results strip and load the saved shot
    fireEvent.click(screen.getByRole("button", { name: /Shots y resultados/ }));
    await waitFor(() => expect(screen.getByText("Shot vertical guardado")).toBeTruthy());

    fireEvent.click(screen.getByRole("button", { name: "Cargar" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "Activo" })).toBeTruthy());

    // Request quote for saved shot
    const quoteBtn = screen.getByRole("button", { name: "Consultar estimación · preflight" });
    fireEvent.click(quoteBtn);
    await waitFor(() => expect(screen.getByText("Cotización formal EvoLink")).toBeTruthy());

    // Click Generar con simulación
    const simBtn = screen.getByRole("button", { name: "Generar con simulación" });
    expect((simBtn as HTMLButtonElement).disabled).toBe(false);
    fireEvent.click(simBtn);

    // Confirm dialog is shown
    expect(screen.getByRole("heading", { name: "Generar video (simulación)" })).toBeTruthy();
    expect(screen.getByText(/MODO DE PRUEBA CONTROLADO/)).toBeTruthy();
    expect(screen.getAllByText(/USD \$0.1600/).length).toBeGreaterThanOrEqual(1);

    // Confirm generation
    fireEvent.click(screen.getByRole("button", { name: "Confirmar generación (simulación)" }));

    // Verify simulation call
    await waitFor(() => expect(apiMocks.simulateShot).toHaveBeenCalledWith("existing-session", "shot-saved-1"));
    await waitFor(() => expect(apiMocks.videoResultBlob).toHaveBeenCalledWith("existing-session", "job-sim-1"));

    // Viewer should switch to video playback
    await waitFor(() => expect(screen.getByRole("button", { name: "Video MP4" })).toBeTruthy());
    expect(screen.getByText(/Video MP4 · seedance-2.0-mini-image-to-video · SUCCEEDED/)).toBeTruthy();
  });

  it("handles Generar video con EvoLink with confirmation dialog, billable notice, quote check, and submission tracking", async () => {
    const rwSession = { ...session, mode: "READ_WRITE" as const };
    apiMocks.get.mockResolvedValue([asset]);
    apiMocks.shots.mockResolvedValue([{
      shotId: "shot-saved-1",
      name: "Shot vertical guardado",
      prompt: "Prompt del shot guardado",
      referenceAssetId: "asset-1",
      aspectRatio: "9:16",
      modelId: model.id,
      durationSeconds: 4,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    }]);

    render(<ProductionV3Prototype managedSession={rwSession} />);
    await waitFor(() => expect(screen.getByRole("button", { name: "Fotograma vertical, asset-1" })).toBeTruthy());

    // Open results strip and load the saved shot
    fireEvent.click(screen.getByRole("button", { name: /Shots y resultados/ }));
    await waitFor(() => expect(screen.getByText("Shot vertical guardado")).toBeTruthy());

    fireEvent.click(screen.getByRole("button", { name: "Cargar" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "Activo" })).toBeTruthy());

    // Before quote, real generation is disabled
    const realBtn = screen.getByRole("button", { name: "Generar video con EvoLink" }) as HTMLButtonElement;
    expect(realBtn.disabled).toBe(true);
    expect(realBtn.title).toContain("Cotiza formalmente");

    // Request quote
    const quoteBtn = screen.getByRole("button", { name: "Consultar estimación · preflight" });
    fireEvent.click(quoteBtn);
    await waitFor(() => expect(screen.getByText("Cotización formal EvoLink")).toBeTruthy());

    // Now real generation button is enabled
    expect(realBtn.disabled).toBe(false);

    // Click Generar video con EvoLink
    fireEvent.click(realBtn);

    // Verify modal elements
    expect(screen.getByRole("heading", { name: "Confirmar generación real con EvoLink" })).toBeTruthy();
    expect(screen.getByText(/AVISO DE OPERACIÓN FACTURABLE/)).toBeTruthy();
    expect(screen.getByText(/EvoLink \(Generación real en la nube\)/)).toBeTruthy();
    expect(screen.getAllByText(/Seedance Mini/).length).toBeGreaterThanOrEqual(1);
    expect(screen.getAllByText(/Shot vertical guardado/).length).toBeGreaterThanOrEqual(1);
    expect(screen.getAllByText(/USD \$0.1600/).length).toBeGreaterThanOrEqual(1);

    // Test CANCELAR closes modal without any call to submitEvoLinkVideo
    const cancelBtn = screen.getByRole("button", { name: "Cancelar" });
    fireEvent.click(cancelBtn);
    expect(screen.queryByRole("heading", { name: "Confirmar generación real con EvoLink" })).toBeNull();
    expect(apiMocks.submitReal).not.toHaveBeenCalled();

    // Reopen modal and confirm
    fireEvent.click(realBtn);
    const confirmBtn = screen.getByRole("button", { name: "Confirmar y generar" });
    fireEvent.click(confirmBtn);

    // Verify submit call was made with exact parameters, estimateId, and confirmCost: true
    await waitFor(() => expect(apiMocks.submitReal).toHaveBeenCalledWith("existing-session", {
      shotId: "shot-saved-1",
      modelId: model.id,
      parameters: {
        duration: 4,
        quality: "480p",
        aspectRatio: "9:16",
        generateAudio: true,
      },
      referenceAssetIds: ["asset-1"],
      referenceFiles: undefined,
      estimateId: "estimate-mock-uuid-1",
      confirmCost: true,
    }));

    // Video blob should be retrieved and shown in viewer
    await waitFor(() => expect(apiMocks.videoResultBlob).toHaveBeenCalledWith("existing-session", "job-real-1"));
    await waitFor(() => expect(screen.getByRole("button", { name: "Video MP4" })).toBeTruthy());
  });

  it("recovers previous jobs upon project open, loads MP4 on demand and toggles viewer modes", async () => {
    const existingJob = {
      jobId: "job-prev-1",
      projectId: "existing-session",
      status: "SUCCEEDED" as const,
      modelId: model.id,
      executionKind: "SIMULATION" as const,
      createdAt: new Date().toISOString(),
      outputArtifacts: [{ artifactId: "art-1", kind: "VIDEO" as const, localPath: ".studio/video-generation/results/job-prev-1.mp4" }],
    };
    apiMocks.get.mockResolvedValue([asset]);
    apiMocks.jobs.mockResolvedValue([existingJob]);

    render(<ProductionV3Prototype managedSession={session} />);
    await waitFor(() => expect(screen.getByRole("button", { name: "Fotograma vertical, asset-1" })).toBeTruthy());

    // Open results strip
    fireEvent.click(screen.getByRole("button", { name: /Shots y resultados/ }));
    await waitFor(() => expect(screen.getByText("SUCCEEDED")).toBeTruthy());

    // Click "Reproducir"
    const playBtn = screen.getByRole("button", { name: "Reproducir" });
    fireEvent.click(playBtn);

    await waitFor(() => expect(apiMocks.videoResultBlob).toHaveBeenCalledWith("existing-session", "job-prev-1"));
    expect(screen.getByRole("button", { name: "En visor" })).toBeTruthy();

    // Switch view modes in viewer header
    const frameBtn = screen.getByRole("button", { name: "Fotograma" });
    const videoBtn = screen.getByRole("button", { name: "Video MP4" });
    expect(videoBtn.classList.contains("is-active")).toBe(true);

    fireEvent.click(frameBtn);
    expect(frameBtn.classList.contains("is-active")).toBe(true);

    fireEvent.click(videoBtn);
    expect(videoBtn.classList.contains("is-active")).toBe(true);
  });

  it("disables Guardar shot with explanatory message when project is in READ_ONLY mode", async () => {
    apiMocks.get.mockResolvedValue([asset]);
    render(<ProductionV3Prototype managedSession={session} />);
    await waitFor(() => expect(screen.getByRole("button", { name: "Fotograma vertical, asset-1" })).toBeTruthy());

    fireEvent.click(screen.getByRole("button", { name: "Fotograma vertical, asset-1" }));
    const saveBtn = screen.getByRole("button", { name: "Guardar shot" }) as HTMLButtonElement;
    expect(saveBtn.disabled).toBe(true);
    expect(saveBtn.title).toContain("solo lectura");
    expect(screen.getByText(/Modo solo lectura: para guardar formalmente se requiere Lectura y escritura/)).toBeTruthy();
  });

  it("enables Guardar shot and successfully saves shot with sanitized payload in READ_WRITE mode", async () => {
    const rwSession = { ...session, mode: "READ_WRITE" as const };
    const savedShot = {
      shotId: "shot-saved-new-1",
      name: "Fotograma vertical · 9:16",
      prompt: "Un primer plano cinematográfico",
      referenceAssetId: "asset-1",
      aspectRatio: "9:16" as const,
      durationSeconds: 4,
      modelId: model.id,
      quality: "480p",
      generateAudio: true,
      label: "EXPERIMENTAL" as const,
      createdAt: new Date().toISOString(),
      referenceFiles: [],
      adaptationLink: { projectId: "PROJECT_fixture", workId: "WORK_fixture", strategyId: "AS_fixture", workTitle: "Obra de fixture", narrativeOrigin: { editorialWorkId: "11111111-1111-4111-8111-111111111111", nodeId: "22222222-2222-4222-8222-222222222222", label: "Manuscrito fixture / Capítulo 3" } },
    };
    apiMocks.collection.mockResolvedValue({ schemaVersion: 1, revision: 1, works: [{ id: "11111111-1111-4111-8111-111111111111", title: "Manuscrito fixture", order: 0 }, { id: "33333333-3333-4333-8333-333333333333", title: "Otra obra", order: 1 }], nodes: [{ id: "22222222-2222-4222-8222-222222222222", workId: "11111111-1111-4111-8111-111111111111", parentId: null, kind: "GROUP", title: "Manuscrito fixture", order: 0, unitType: "CHAPTER" }, { id: "44444444-4444-4444-8444-444444444444", workId: "33333333-3333-4333-8333-333333333333", parentId: null, kind: "GROUP", title: "Capítulo ajeno", order: 0, unitType: "CHAPTER" }] });
    apiMocks.get.mockResolvedValue([asset]);
    apiMocks.createShot.mockResolvedValue(savedShot);

    render(<ProductionV3Prototype managedSession={rwSession} adaptationHandoff={{ workId: "WORK_fixture", workTitle: "Obra de fixture", strategyId: "AS_fixture", editorialWorkId: "11111111-1111-4111-8111-111111111111" }} />);
    await waitFor(() => expect(screen.getByRole("button", { name: "Fotograma vertical, asset-1" })).toBeTruthy());

    // Select frame and type prompt
    fireEvent.click(screen.getByRole("button", { name: "Fotograma vertical, asset-1" }));
    const promptInput = screen.getByPlaceholderText("Describe movimiento, cámara y atmósfera…");
    fireEvent.change(promptInput, { target: { value: "Un primer plano cinematográfico" } });

    const originSelect = await screen.findByRole("combobox", { name: "Origen narrativo" });
    expect(Array.from((originSelect as HTMLSelectElement).options).some(option => option.value === "44444444-4444-4444-8444-444444444444")).toBe(false);
    fireEvent.change(originSelect, { target: { value: "22222222-2222-4222-8222-222222222222" } });
    const saveBtn = screen.getByRole("button", { name: "Guardar shot" }) as HTMLButtonElement;
    await waitFor(() => expect(saveBtn.disabled).toBe(false));

    fireEvent.click(saveBtn);

    await waitFor(() => expect(apiMocks.createShot).toHaveBeenCalledWith("existing-session", {
      name: "Fotograma vertical · 9:16",
      prompt: "Un primer plano cinematográfico",
      referenceAssetId: "asset-1",
      durationSeconds: 4,
      aspectRatio: "9:16",
      modelId: model.id,
      quality: "480p",
      generateAudio: true,
      referenceAssetIds: undefined,
      referenceFiles: undefined,
      adaptationLink: { workId: "WORK_fixture", strategyId: "AS_fixture", narrativeOriginNodeId: "22222222-2222-4222-8222-222222222222" },
    }));

    await waitFor(() => expect(screen.getByText("Shot guardado y vinculado a Obra de fixture · Manuscrito fixture / Capítulo 3.")).toBeTruthy());
    expect(screen.getByText("Shot vinculado a Obra de fixture")).toBeTruthy();
  });
});


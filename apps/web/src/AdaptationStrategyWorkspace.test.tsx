// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AdaptationStrategyWorkspace } from "./AdaptationStrategyWorkspace.js";
import type { AdaptationStrategyView, ProjectBible, VertoriaApi } from "./api.js";

afterEach(cleanup);

const bible = {
  status: "READY",
  bible: { works: [{ workId: "WORK_test", title: "Obra de prueba" }] },
} as unknown as ProjectBible;

const notCreated = {
  status: "NOT_CREATED",
  strategy: null,
  effectiveReady: false,
  missingDivisionIds: [],
  missingEntityIds: [],
  missingFactIds: [],
  warnings: [],
  availableWorks: [],
  availableDivisions: [],
  availableEntities: [],
  availableFacts: [],
} satisfies AdaptationStrategyView;

const notAvailable = {
  ...notCreated,
  status: "NOT_AVAILABLE",
  warnings: ["No hay una Biblia disponible."],
} satisfies AdaptationStrategyView;

const approvedStrategy = {
  ...notCreated,
  status: "READY",
  effectiveReady: true,
  strategy: {
    strategyId: "AS_fixture_01",
    projectId: "PROJECT_fixture",
    workId: "WORK_test",
    approvalStatus: "APPROVED",
    upstreamStatus: "CURRENT",
    inputSnapshot: {},
    approvalHistory: [],
    createdAt: "2026-10-21T00:00:00.000Z",
    updatedAt: "2026-10-21T00:00:00.000Z",
    approvedAt: "2026-10-21T00:00:00.000Z",
    targetFormat: { type: "VERTICAL_SHORT_DRAMA", aspectRatio: "9:16" },
    durationPolicy: { minSeconds: 45, targetSeconds: 60, maxSeconds: 90 },
    episodeCountPolicy: { type: "AUTO" },
    sourceScope: { type: "FULL_WORK" },
    fidelityPolicy: "BALANCED",
    canonPolicy: "PRESERVE_CONFIRMED",
    pacingPolicy: "BALANCED",
    openingHookPolicy: "PREFERRED",
    hookWindowSeconds: 5,
    endingPolicy: "CLIFFHANGER_PREFERRED",
    narrationPolicy: "ALLOW",
    dialoguePolicy: "BALANCED",
    adaptationPriorities: ["FIDELITY"],
    productionConstraints: { preferExistingAssets: false },
    protectedEntityIds: [],
    protectedFactIds: [],
    transformationPermissions: { allowEventReordering: true, allowCharacterMerging: false, allowLocationMerging: false, allowNarrationCompression: true },
  },
} satisfies AdaptationStrategyView;

function makeApi(strategy: Promise<AdaptationStrategyView>, shots: Awaited<ReturnType<VertoriaApi["listManualVideoShots"]>> = [], works: {id:string;title:string;order:number}[] = []) {
  return {
    projectBible: vi.fn(async () => bible),
    adaptationStrategy: vi.fn(() => strategy),
    updateAdaptationStrategy: vi.fn(async (_sessionId:string,_workId:string,input:import("./api.js").StrategyDraftInput) => ({ ...approvedStrategy, strategy: { ...approvedStrategy.strategy!, ...input } })),
    listManualVideoShots: vi.fn(async () => shots),
    getWritingCollection: vi.fn(async () => ({ schemaVersion: 1 as const, revision: 0, works, nodes: [] })),
    setAdaptationEditorialSource: vi.fn(async (_sessionId:string,_workId:string,editorialWorkId:string|null) => ({ ...approvedStrategy, strategy: { ...approvedStrategy.strategy!, ...(editorialWorkId ? { editorialWorkId } : {}) } })),
  } as unknown as VertoriaApi;
}

describe("AdaptationStrategyWorkspace status feedback", () => {
  it("shows the pending state and then the real not-created state", async () => {
    let resolveStrategy!: (value: AdaptationStrategyView) => void;
    const api = makeApi(new Promise((resolve) => { resolveStrategy = resolve; }));
    render(<AdaptationStrategyWorkspace sessionId="session" mode="READ_ONLY" api={api} onOpenCanon={vi.fn()} />);

    expect(await screen.findByText("Consultando estrategia...")).toBeTruthy();
    resolveStrategy(notCreated);
    expect(await screen.findByText("No existe una estrategia todavía.")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Crear borrador" })).toBeNull();
  });

  it("reports a real strategy request failure", async () => {
    let rejectStrategy!: (reason: Error) => void;
    const api = makeApi(new Promise((_, reject) => { rejectStrategy = reject; }));
    render(<AdaptationStrategyWorkspace sessionId="session" mode="READ_ONLY" api={api} onOpenCanon={vi.fn()} />);

    await screen.findByText("Consultando estrategia...");
    rejectStrategy(new Error("Conexión no disponible."));
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("Error al consultar la estrategia.");
    expect(alert.textContent).toContain("Conexión no disponible.");
    await waitFor(() => expect(api.adaptationStrategy).toHaveBeenCalledWith("session", "WORK_test"));
  });

  it("preserves the backend meaning of an unavailable strategy", async () => {
    const api = makeApi(Promise.resolve(notAvailable));
    render(<AdaptationStrategyWorkspace sessionId="session" mode="READ_ONLY" api={api} onOpenCanon={vi.fn()} />);

    expect(await screen.findByText("La estrategia no está disponible para esta obra.")).toBeTruthy();
    expect(screen.getByText("No hay una Biblia disponible.")).toBeTruthy();
    expect(screen.queryByText("No existe una estrategia todavía.")).toBeNull();
  });

  it("offers the production handoff only for an approved, current strategy", async () => {
    const onOpenProduction = vi.fn();
    const api = makeApi(Promise.resolve(approvedStrategy));
    render(<AdaptationStrategyWorkspace sessionId="session" mode="READ_WRITE" api={api} onOpenCanon={vi.fn()} onOpenProduction={onOpenProduction} />);

    const handoff = await screen.findByRole("button", { name: "Continuar a Producción" });
    expect(handoff).toBeTruthy();
    fireEvent.click(handoff);
    expect(onOpenProduction).toHaveBeenCalledWith({ workId: "WORK_test", workTitle: "Obra de prueba", strategyId: "AS_fixture_01" });
    expect(api.adaptationStrategy).toHaveBeenCalledWith("session", "WORK_test");
  });

  it("blocks an invalid language tag without PATCH retries and saves a valid tag", async () => {
    const api = makeApi(Promise.resolve(approvedStrategy));
    render(<AdaptationStrategyWorkspace sessionId="session" mode="READ_WRITE" api={api} onOpenCanon={vi.fn()} onOpenProduction={vi.fn()} />);
    await screen.findByRole("button", { name: "Continuar a Producción" });
    const language = screen.getByLabelText("Idioma objetivo");
    fireEvent.change(language, { target: { value: "Español" } });
    expect((await screen.findByRole("alert")).textContent).toContain("código de idioma válido");
    const save = screen.getByRole("button", { name: "Guardar borrador" });
    expect((save as HTMLButtonElement).disabled).toBe(true);
    expect(api.updateAdaptationStrategy).not.toHaveBeenCalled();

    fireEvent.change(language, { target: { value: "es-MX" } });
    expect((save as HTMLButtonElement).disabled).toBe(false);
    fireEvent.click(save);
    await screen.findByText("Borrador guardado.");
    expect(api.updateAdaptationStrategy).toHaveBeenCalledTimes(1);
    expect(api.updateAdaptationStrategy).toHaveBeenCalledWith("session", "WORK_test", expect.objectContaining({ targetLanguage: "es-MX" }));
  });

  it("persists the selected editorial source and carries its stable ID into the production handoff", async () => {
    const onOpenProduction = vi.fn();
    const editorialWorkId = "11111111-1111-4111-8111-111111111111";
    const api = makeApi(Promise.resolve(approvedStrategy), [], [{ id: editorialWorkId, title: "Manuscrito", order: 0 }]);
    render(<AdaptationStrategyWorkspace sessionId="session" mode="READ_WRITE" api={api} onOpenCanon={vi.fn()} onOpenProduction={onOpenProduction} />);
    await screen.findByRole("button", { name: "Continuar a Producción" });
    fireEvent.change(screen.getByLabelText("Obra editorial de origen"), { target: { value: editorialWorkId } });
    fireEvent.click(screen.getByRole("button", { name: "Guardar origen" }));
    await waitFor(() => expect(api.setAdaptationEditorialSource).toHaveBeenCalledWith("session", "WORK_test", editorialWorkId));
    fireEvent.click(screen.getByRole("button", { name: "Continuar a Producción" }));
    expect(onOpenProduction).toHaveBeenCalledWith({ workId: "WORK_test", workTitle: "Obra de prueba", strategyId: "AS_fixture_01", editorialWorkId });
  });

  it("lists persisted linked shots for the selected work and reopens their strategy context", async () => {
    const onOpenProduction = vi.fn();
    const shots = [{ shotId: "shot-1", name: "Encuentro", prompt: "Movimiento", referenceAssetId: "FRAME_1", referencePath: "assets/frame.png", aspectRatio: "9:16" as const, durationSeconds: 4, label: "EXPERIMENTAL" as const, createdAt: "2026-10-21T00:00:00.000Z", adaptationLink: { projectId: "PROJECT_fixture", workId: "WORK_test", strategyId: "AS_fixture_01", workTitle: "Obra de prueba", narrativeOrigin: { editorialWorkId: "11111111-1111-4111-8111-111111111111", nodeId: "22222222-2222-4222-8222-222222222222", label: "Manuscrito / Capítulo 1" } } }];
    const api = makeApi(Promise.resolve(approvedStrategy), shots);
    render(<AdaptationStrategyWorkspace sessionId="session" mode="READ_ONLY" api={api} onOpenCanon={vi.fn()} onOpenProduction={onOpenProduction} />);
    await screen.findByText("Shots vinculados a esta obra (1)");
    expect(await screen.findByText("Origen: Manuscrito / Capítulo 1")).toBeTruthy();
    const open = await screen.findByRole("button", { name: "Abrir en Producción" });
    expect(screen.getByText("Encuentro")).toBeTruthy();
    fireEvent.click(open);
    expect(onOpenProduction).toHaveBeenCalledWith({ workId: "WORK_test", workTitle: "Obra de prueba", strategyId: "AS_fixture_01" });
  });
});

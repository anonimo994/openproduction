// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AdaptationNarrativeBreakdown } from "./AdaptationNarrativeBreakdown.js";
import type { Episode, Scene, VertoriaApi } from "./api.js";

afterEach(cleanup);

describe("AdaptationNarrativeBreakdown screenplay editor", () => {
  it("writes a scene script, saves it, closes and reopens the persisted draft", async () => {
    const scene: Scene = { id: "scene-1", episodeId: "episode-1", code: "SC01", title: "La tormenta", description: "Una llegada", status: "DRAFT", order: 0, version: 1, narrativeOriginNodeId: "node-1" };
    const episode: Episode = { id: "episode-1", code: "ADAPT_01", title: "Piloto", description: "Resumen", status: "DRAFT", version: 1, adaptationBreakdown: { link: { projectId: "project-1", workId: "work-1", strategyId: "strategy-1", editorialWorkId: "editorial-1" }, episodeNumber: 1, sourceNodeIds: ["node-1"] } };
    const updateProductionScene = vi.fn(async (_session: string, current: Scene, patch: Partial<Pick<Scene, "screenplay">>) => ({ ...current, ...patch, version: current.version + 1 }));
    const api = {
      getWritingCollection: vi.fn(async () => ({ schemaVersion: 1, revision: 1, works: [{ id: "editorial-1", title: "Obra sintética", order: 0 }], nodes: [{ id: "node-1", workId: "editorial-1", parentId: null, kind: "GROUP", title: "Capítulo de origen", order: 0, unitType: "CHAPTER" }] })),
      listProductionEpisodes: vi.fn(async () => [episode]),
      listSources: vi.fn(async () => []),
      listProductionScenes: vi.fn(async () => [scene]),
      updateProductionScene,
    } as unknown as VertoriaApi;

    render(<AdaptationNarrativeBreakdown sessionId="fixture-session" mode="READ_WRITE" api={api} workId="work-1" workTitle="Obra sintética" strategyId="strategy-1" projectId="project-1" editorialWorkId="editorial-1" onBack={vi.fn()} />);

    fireEvent.click(await screen.findByRole("button", { name: "Escribir guion" }));
    fireEvent.change(screen.getByLabelText("Encabezado de escena"), { target: { value: "INT. MUELLE — NOCHE" } });
    fireEvent.click(screen.getByRole("button", { name: "+ Acción" }));
    fireEvent.change(screen.getByLabelText("Acción 1"), { target: { value: "La lluvia golpea el muelle." } });
    fireEvent.click(screen.getByRole("button", { name: "+ Personaje" }));
    fireEvent.change(screen.getByLabelText("Personaje 2"), { target: { value: "LINA" } });
    fireEvent.click(screen.getByRole("button", { name: "+ Diálogo" }));
    fireEvent.change(screen.getByLabelText("Diálogo 3"), { target: { value: "No pienso dejarles aquí." } });
    fireEvent.change(screen.getByLabelText("Duración estimada (segundos)"), { target: { value: "45" } });
    fireEvent.click(screen.getByRole("button", { name: "Guardar guion" }));

    await waitFor(() => expect(updateProductionScene).toHaveBeenCalledOnce());
    expect(updateProductionScene).toHaveBeenCalledWith("fixture-session", scene, { screenplay: { heading: "INT. MUELLE — NOCHE", estimatedDurationSeconds: 45, blocks: [{ type: "ACTION", text: "La lluvia golpea el muelle." }, { type: "CHARACTER", text: "LINA" }, { type: "DIALOGUE", text: "No pienso dejarles aquí." }] } });
    expect(await screen.findByText("Origen: Capítulo de origen")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Cerrar guion" }));
    fireEvent.click(screen.getByRole("button", { name: "Abrir guion" }));
    expect((await screen.findByLabelText("Encabezado de escena") as HTMLInputElement).value).toBe("INT. MUELLE — NOCHE");
    expect((screen.getByLabelText("Diálogo 3") as HTMLTextAreaElement).value).toBe("No pienso dejarles aquí.");
  });
});

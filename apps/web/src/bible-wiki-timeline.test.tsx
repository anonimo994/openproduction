// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { BibleWikiTimeline } from "./BibleWikiTimeline.js";
import type { NarrativeTimelineEntry } from "./api.js";

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });
const entry = (id: string, title: string, chronologicalOrder: number, appearanceOrder?: number, editorialStatus: NarrativeTimelineEntry["editorialStatus"] = "DRAFT"): NarrativeTimelineEntry => ({
  eventId: `123e4567-e89b-42d3-a456-${id.padStart(12, "0")}`, projectId: "fixture", title, chronologicalOrder,
  temporalKind: "UNKNOWN", participantIdentityIds: [], placeIdentityIds: [],
  appearances: appearanceOrder === undefined ? [] : [{ appearanceId: `123e4567-e89b-42d3-a456-${(Number(id) + 10).toString().padStart(12, "0")}`, order: appearanceOrder }],
  provenance: [], editorialStatus, revision: 1, createdAt: "2026-01-01T00:00:00.000Z", updatedAt: "2026-01-01T00:00:00.000Z",
  history: [{ revision: 1, changedAt: "2026-01-01T00:00:00.000Z", summary: "Created" }],
});
const order = () => [...document.querySelectorAll(".bible-timeline-list strong")].map(node => node.textContent);
const show = (entries: NarrativeTimelineEntry[]) => {
  const fetchMock = vi.fn(async (_input: RequestInfo | URL) => new Response(JSON.stringify({ data: entries }), { status: 200 }));
  vi.stubGlobal("fetch", fetchMock);
  render(<BibleWikiTimeline sessionId="fixture" mode="READ_ONLY" identities={[]} onOpenIdentity={() => undefined} />);
  return fetchMock;
};
describe("Bible Wiki timeline view controls", () => {
  it("keeps the empty state distinct from a filtered search and hides writes in READ_ONLY", async () => {
    show([]);
    expect(await screen.findByText(/no hay acontecimientos registrados/i)).toBeTruthy();
    expect(screen.getByText("La cronología no infiere ni crea eventos automáticamente.")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Nuevo acontecimiento" })).toBeNull();
  });
  it("supports all chronological and narrative directions without writing", async () => {
    const fetchMock = show([entry("3", "Alpha", 8, 1), entry("2", "Beta", 1), entry("1", "Gamma", 4, 3)]);
    await screen.findByRole("navigation", { name: "Acontecimientos" });
    expect(order()).toEqual(["Beta", "Gamma", "Alpha"]);
    fireEvent.click(screen.getByRole("button", { name: /Ordenar/ }));
    fireEvent.click(screen.getByRole("button", { name: "Descendente" }));
    expect(order()).toEqual(["Alpha", "Gamma", "Beta"]);
    fireEvent.click(screen.getByRole("button", { name: /Ordenar/ }));
    fireEvent.click(screen.getByRole("button", { name: /Presentaci.n narrativa/ }));
    expect(order()).toEqual(["Beta", "Gamma", "Alpha"]);
    fireEvent.click(screen.getByRole("button", { name: /Ordenar/ }));
    fireEvent.click(screen.getByRole("button", { name: "Ascendente" }));
    expect(order()).toEqual(["Alpha", "Gamma", "Beta"]);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
  it("sorts titles in both directions and uses a deterministic tie-breaker", async () => {
    show([entry("3", "Beta", 5), entry("2", "alpha", 5), entry("1", "Alpha", 5)]);
    await screen.findByRole("navigation", { name: "Acontecimientos" });
    fireEvent.click(screen.getByRole("button", { name: /Ordenar/ }));
    fireEvent.click(screen.getByRole("button", { name: "Nombre" }));
    expect(order()).toEqual(["Alpha", "alpha", "Beta"]);
    fireEvent.click(screen.getByRole("button", { name: /Ordenar/ }));
    fireEvent.click(screen.getByRole("button", { name: "Descendente" }));
    expect(order()).toEqual(["Beta", "alpha", "Alpha"]);
  });
  it("filters by persisted editorial status", async () => {
    show([entry("1", "Draft event", 1), entry("2", "Reviewed event", 2, undefined, "REVIEWED")]);
    await screen.findByRole("navigation", { name: "Acontecimientos" });
    fireEvent.click(screen.getByRole("button", { name: "Filtros" }));
    fireEvent.change(screen.getByLabelText("Filtrar por estado editorial"), { target: { value: "REVIEWED" } });
    expect(order()).toEqual(["Reviewed event"]);
  });
  it("searches titles and closes the sort dialog with Escape", async () => {
    show([entry("1", "Found event", 1), entry("2", "Other event", 2)]);
    await screen.findByRole("navigation", { name: "Acontecimientos" });
    fireEvent.change(screen.getByRole("textbox", { name: /Buscar acontecimientos/ }), { target: { value: "missing" } });
    expect(await screen.findByText(/no hay coincidencias/i)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /Ordenar/ }));
    expect(screen.getByRole("dialog", { name: /Opciones de ordenamiento/ })).toBeTruthy();
    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.queryByRole("dialog", { name: /Opciones de ordenamiento/ })).toBeNull();
  });
});




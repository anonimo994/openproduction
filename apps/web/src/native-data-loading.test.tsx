// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DiscoveryView, SourcesView } from "./App.js";

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe("persisted native data loading failures", () => {
  it("shows a recoverable Sources error instead of an endless loading state", async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ error: { code: "NOT_FOUND", message: "Route not found" } }), { status: 404, headers: { "Content-Type": "application/json" } }));
    vi.stubGlobal("fetch", fetchMock);
    render(<SourcesView sessionId="session" mode="READ_ONLY" refresh={0} busy={false} onImport={() => undefined} onError={() => undefined} />);
    expect(await screen.findByRole("alert")).toBeTruthy();
    expect(screen.getByText("No se pudieron leer las fuentes")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Reintentar" })).toBeTruthy();
    expect(screen.queryByText("Leyendo fuentes…")).toBeNull();
  });

  it("shows a recoverable Discovery error instead of an endless loading state", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ error: { code: "INVALID_SOURCE_MANIFEST", message: "Invalid source manifest" } }), { status: 422, headers: { "Content-Type": "application/json" } })));
    render(<DiscoveryView sessionId="session" mode="READ_ONLY" />);
    expect(await screen.findByText("No se pudo cargar Descubrimiento")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Reintentar" })).toBeTruthy();
    expect(screen.queryByText("Leyendo Descubrimiento…")).toBeNull();
  });
});

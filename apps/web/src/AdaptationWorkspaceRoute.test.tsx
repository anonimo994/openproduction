// @vitest-environment jsdom
import { cleanup, render, screen, act, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Mode, VertoriaApi } from "./api.js";
import { AdaptationWorkspaceRoute } from "./AdaptationWorkspaceRoute.js";

const moduleGate = vi.hoisted(() => ({ release: undefined as (() => void) | undefined }));

vi.mock("./AdaptationStrategyWorkspace.js", () => new Promise((resolve) => {
  moduleGate.release = () => resolve({
    AdaptationStrategyWorkspace: () => <div>{"Contenido de Adaptaci\u00f3n cargado"}</div>,
  });
}));

afterEach(() => {
  cleanup();
  moduleGate.release = undefined;
});

describe("AdaptationWorkspaceRoute", () => {
  it("shows accessible loading feedback until the lazy workspace is ready", async () => {
    render(<AdaptationWorkspaceRoute sessionId="fixture" mode={"READ_ONLY" as Mode} api={{} as VertoriaApi} onOpenCanon={vi.fn()} />);

    expect(screen.getByRole("status").textContent).toBe("Abriendo Adaptaci\u00f3n\u2026");
    await waitFor(() => expect(moduleGate.release).toBeTypeOf("function"));
    await act(async () => { moduleGate.release?.(); });
    expect(await screen.findByText("Contenido de Adaptaci\u00f3n cargado")).toBeTruthy();
    expect(screen.queryByRole("status")).toBeNull();
  });
});

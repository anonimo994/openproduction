// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DiscoveryView } from "./App.js";

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe("Discovery confirmed work form", () => {
  it("renders accessible structured source rows and keeps confirmed work distinct from candidates", async () => {
    const sourceId = "SRC_12345678123442348234123456789abc";
    const discovery = { status: "READY", sourceCount: 1, normalizedSourceCount: 1, discovery: {
      discoveryVersion: "3", status: "READY", sourceSnapshots: [{ sourceId, displayName: "CH001 · novela.md", normalizationStatus: "READY", blockCount: 8, characterCount: 120, provenance: { legacyChapterId: "CH001", legacyCanonStatus: "ACTIVE_CANON" } }, { sourceId: "SRC_12345678123442348234123456789abd", displayName: "CH002 · novela-2.md", normalizationStatus: "READY", blockCount: 6, characterCount: 90, provenance: { legacyChapterId: "CH002", legacyCanonStatus: "DRAFT" } }],
      reviewedWorks: [{ workId: "WORK_1", title: "Sample Production", sourceIds: [sourceId], divisionCandidateIds: [], reviewStatus: "CONFIRMED", confirmedAt: "2026-10-16T00:00:00.000Z" }],
      workCandidates: [{ candidateId: "WC_1", confidence: 0.9, method: "TEST", reasons: ["evidencia"], reviewStatus: "UNREVIEWED", evidence: [], title: "Obra propuesta" }], titleCandidates: [], sourceRoleCandidates: [], structureCandidates: [], ambiguities: [],
    } };
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ data: discovery }), { status: 200, headers: { "Content-Type": "application/json" } })));
    render(<DiscoveryView sessionId="session" mode="READ_WRITE" />);
    expect(await screen.findByLabelText("Título de la obra")).toBeTruthy();
    expect(screen.getByRole("group", { name: "Fuentes disponibles" })).toBeTruthy();
    expect(screen.getByRole("checkbox", { name: /CH001 · novela\.md.*Capítulo CH001.*Disponible.*ya asignada a una obra.*ACTIVE_CANON/ }).hasAttribute("disabled")).toBe(true);
    const availableSource = screen.getByRole("checkbox", { name: /CH002 · novela-2\.md.*Disponible.*sin asignar.*DRAFT/ });
    expect(availableSource).toBeTruthy();
    expect(screen.getByText("Sample Production")).toBeTruthy();
    expect(screen.getByText("1 Sources · confirmado")).toBeTruthy();
    expect(screen.getByText(/CANDIDATOS DE DISCOVERY/)).toBeTruthy();
    fireEvent.click(availableSource);
    expect((availableSource as HTMLInputElement).checked).toBe(true);
  });
});

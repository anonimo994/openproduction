// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { EntitiesView } from "./App.js";
import type { EntityExtraction } from "./api.js";

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

const sourceId = "SRC_12345678123442348234123456789abc";
const baseCandidate = {
  confidence: 0.9,
  methods: ["NAME_WITH_ACTION_CONTEXT"],
  reasons: ["Señal contextual"],
  aliasCandidates: [],
};
const candidate = (id: string, name: string, type: "CHARACTER" | "LOCATION", reviewStatus: "UNREVIEWED" | "ACCEPTED", count: number) => ({
  ...baseCandidate,
  candidateId: `EC_${id.repeat(32)}`,
  nameCandidate: name,
  typeCandidate: type,
  reviewStatus,
  mentionIds: Array.from({ length: count }, (_, i) => `EM_${id.repeat(30)}${String(i).padStart(2, "0")}`),
  sourceIds: [sourceId],
});
const mateo = candidate("a", "Mateo", "CHARACTER", "UNREVIEWED", 1);
const lucia = candidate("b", "Lucia", "CHARACTER", "UNREVIEWED", 3);
const ada = candidate("c", "Ada", "CHARACTER", "ACCEPTED", 2);
const nora = candidate("d", "Nora", "LOCATION", "UNREVIEWED", 1);
const mentions = [mateo, lucia, ada, nora].flatMap((item) => item.mentionIds.map((mentionId) => ({
  mentionId,
  candidateId: item.candidateId,
  sourceId,
  sourceDisplayName: "novela.txt",
  surfaceText: item.nameCandidate,
  startOffset: 7,
  endOffset: item.nameCandidate.length + 7,
  excerpt: `&nbsp;—${item.nameCandidate} abrió la puerta`,
  excerptStart: 0,
  locator: { lineStart: 1 },
  method: "TEST",
  confidence: 0.9,
})));
const initial: EntityExtraction = {
  status: "READY",
  sourceCount: 1,
  normalizedSourceCount: 1,
  extraction: {
    candidates: [mateo, lucia, ada, nora],
    mentions,
    ambiguities: [{ ambiguityId: "EA_123", code: "POSSIBLE_ALIAS", message: "Revisar posible alias.", candidateIds: [ada.candidateId], aliasCandidateIds: [], reviewStatus: "UNREVIEWED" }],
    sourceSnapshots: [{ sourceId, normalizationStatus: "READY" }],
    confirmedEntities: [{entityId:"123e4567-e89b-42d3-a456-426614174000",candidateId:ada.candidateId,workCandidateId:"WORK_A",sourceId,displayName:"Ada",surfaceForms:["Ada Lovelace"],type:"CHARACTER",mentionIds:[...ada.mentionIds],origin:"EXTRACTED",createdAt:"2026-01-01T00:00:00.000Z"}],
  },
};

function useExtraction(data = initial) {
  const fetchMock = vi.fn(async () => new Response(JSON.stringify({ data }), { status: 200, headers: { "Content-Type": "application/json" } }));
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

describe("Entities workspace", () => {
  it("keeps candidate selection visible after review and renders source evidence as text", async () => {
    let current = initial;
    const fetchMock = vi.fn(async (_url: RequestInfo | URL, options?: RequestInit) => {
      if (options?.method === "POST") current = { ...initial, extraction: { ...initial.extraction!, candidates: [{ ...mateo, reviewStatus: "ACCEPTED" }] } };
      return new Response(JSON.stringify({ data: current }), { status: 200, headers: { "Content-Type": "application/json" } });
    });
    vi.stubGlobal("fetch", fetchMock);
    render(<EntitiesView sessionId="session" mode="READ_WRITE" />);
    fireEvent.change(await screen.findByLabelText("Estado de revisión"), { target: { value: "ALL" } });
    fireEvent.click(await screen.findByRole("button", { name: /Mateo.*Personaje/ }));
    expect(await screen.findByText("Mateo", { selector: "mark" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Aceptar como nueva entidad" }));
    await waitFor(() => expect(screen.getByText("Entidad aceptada.")).toBeTruthy());
    expect(screen.getByRole("heading", { name: "Mateo" })).toBeTruthy();
    expect(fetchMock).toHaveBeenCalledWith(expect.stringContaining("/review"), expect.objectContaining({ method: "POST" }));
  });

  it("offers coreference and mention review for pending candidates without a separate save step", async () => {
    useExtraction();
    render(<EntitiesView sessionId="session" mode="READ_WRITE" />);
    fireEvent.click(await screen.findByRole("button", { name: /Mateo.*Personaje/ }));
    expect(screen.queryByRole("button", { name: "Guardar cambios" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Es la misma entidad que..." }));
    const dialog=screen.getByRole("dialog",{name:"Vincular a una entidad existente"});
    fireEvent.change(within(dialog).getByLabelText("Buscar entidad existente"),{target:{value:"Ada"}});
    expect(within(dialog).getByRole("button",{name:/Ada/})).toBeTruthy();
    fireEvent.click(within(dialog).getByRole("button",{name:/Ada/}));
    expect(within(dialog).getByText(/menciones de "Mateo" se asociarán a "Ada"/)).toBeTruthy();
    fireEvent.click(within(dialog).getByRole("button",{name:"Cancelar"}));
    expect(screen.queryByRole("dialog")).toBeNull();
    fireEvent.click(screen.getByRole("button",{name:"Revisar menciones"}));
    expect(screen.getByLabelText("Estado de asignación")).toBeTruthy();
    expect(screen.getAllByRole("button",{name:"No es esta entidad"}).length).toBeGreaterThan(0);
  });

  it("suggests a confirmed base name for a pending honorific form without merging it", async () => {
    const maese = candidate("e", "Maese Orin", "CHARACTER", "UNREVIEWED", 1);
    const maeseMention = { ...mentions[0]!, mentionId: maese.mentionIds[0]!, candidateId: maese.candidateId, surfaceText: "Maese Orin", endOffset: 17, excerpt: "Maese Orin llegó" };
    const data: EntityExtraction = { ...initial, extraction: { ...initial.extraction!, candidates: [...initial.extraction!.candidates, maese], mentions: [...initial.extraction!.mentions, maeseMention], confirmedEntities: [...initial.extraction!.confirmedEntities, { entityId: "223e4567-e89b-42d3-a456-426614174001", candidateId: "EC_ffffffffffffffffffffffffffffffff", workCandidateId: "WORK_A", sourceId, displayName: "Orin", surfaceForms: ["Orin"], type: "CHARACTER", mentionIds: [], origin: "EXTRACTED", createdAt: "2026-01-01T00:00:00.000Z" }] } };
    useExtraction(data);
    render(<EntitiesView sessionId="session" mode="READ_WRITE" />);
    fireEvent.click(await screen.findByRole("button", { name: /Maese Orin.*Personaje/ }));
    expect(document.querySelector(".discovery-detail .readonly-note")?.textContent).toContain("Posible coincidencia:");
    expect(document.querySelector(".discovery-detail .readonly-note")?.textContent).toContain("Orin");
    expect(screen.getByRole("button", { name: "Es la misma entidad que..." })).toBeTruthy();
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("decodes evidence snippets only for display while preserving offsets, locator, and inert HTML", async () => {
    const rawExcerpt = "&nbsp;<script>window.entitySnippetAttack = true</script>&amp;—Mateo abrió la puerta";
    const rawStart = rawExcerpt.indexOf("Mateo");
    const extraction = initial.extraction!;
    const data: EntityExtraction = { ...initial, extraction: { ...extraction, mentions: extraction.mentions.map((mention) => mention.candidateId === mateo.candidateId ? { ...mention, excerpt: rawExcerpt, excerptStart: 0, startOffset: rawStart, endOffset: rawStart + mention.surfaceText.length } : mention) } };
    useExtraction(data);
    render(<EntitiesView sessionId="session" mode="READ_ONLY" />);
    fireEvent.click(await screen.findByRole("button", { name: /Mateo.*Personaje/ }));
    expect(await screen.findByText("Mateo", { selector: "mark" })).toBeTruthy();
    expect(document.querySelector(".discovery-detail .discovery-evidence p")?.textContent).toBe(" <script>window.entitySnippetAttack = true</script>&—Mateo abrió la puerta");
    expect(document.querySelector(".discovery-detail script")).toBeNull();
    expect((window as Window & { entitySnippetAttack?: boolean }).entitySnippetAttack).toBeUndefined();
    expect(data.extraction?.mentions[0]?.excerpt).toBe(rawExcerpt);
    expect(data.extraction?.mentions[0]?.startOffset).toBe(rawStart);
    expect(data.extraction?.mentions[0]?.locator.lineStart).toBe(1);
  });

  it("shows accessible review controls before the evidence list and starts with pending candidates", async () => {
    useExtraction();
    render(<EntitiesView sessionId="session" mode="READ_WRITE" />);
    expect((await screen.findByLabelText("Estado de revisión") as HTMLSelectElement).value).toBe("UNREVIEWED");
    fireEvent.click(await screen.findByRole("button", { name: /Mateo.*Personaje/ }));
    const controls = await screen.findByRole("region", { name: "Revisión de entidad" });
    expect(controls.compareDocumentPosition(screen.getByRole("heading", { name: /Menciones/ })) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(screen.getByLabelText("Nombre visible")).toBeTruthy();
    expect(screen.getByLabelText("Tipo de entidad")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Aceptar como nueva entidad" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Rechazar" })).toBeTruthy();
  });

  it("styles and labels every filter accessibly, applies filters, and preserves the compatible selection and total counts", async () => {
    useExtraction();
    render(<EntitiesView sessionId="session" mode="READ_ONLY" />);

    const search = await screen.findByLabelText("Buscar por nombre");
    const type = screen.getByLabelText("Tipo");
    const review = screen.getByLabelText("Estado de revisión");
    const ambiguity = screen.getByLabelText("Ambigüedad");
    const sort = screen.getByLabelText("Orden");
    const single = screen.getByLabelText("Una sola mención");
    expect(screen.getByRole("group", { name: "Filtros de candidatos" })).toBeTruthy();
    for (const control of [search, type, review, ambiguity, sort]) expect(control.classList.contains("studio-form-control")).toBe(true);
    expect(single.classList.contains("studio-checkbox")).toBe(true);
    expect(search.tabIndex).toBe(0);
    expect(screen.getByText("4 candidatos · 7 menciones · 1 ambigüedad")).toBeTruthy();

    expect((review as HTMLSelectElement).value).toBe("UNREVIEWED");
    expect(document.querySelectorAll(".discovery-list .discovery-candidate")).toHaveLength(3);
    fireEvent.change(review, { target: { value: "ALL" } });
    const rows = () => Array.from(document.querySelectorAll(".discovery-list .discovery-candidate"));
    fireEvent.change(sort, { target: { value: "NAME" } });
    expect(rows()[0]?.textContent).toContain("Ada");
    fireEvent.change(search, { target: { value: "Ada" } });
    fireEvent.click(await screen.findByRole("button", { name: /Ada.*2 menciones/ }));
    expect(screen.getByRole("heading", { name: "Ada" })).toBeTruthy();
    fireEvent.change(type, { target: { value: "CHARACTER" } });
    fireEvent.change(review, { target: { value: "ACCEPTED" } });
    fireEvent.change(ambiguity, { target: { value: "AMBIGUOUS" } });
    expect(await screen.findByRole("button", { name: /Ada.*2 menciones/ })).toBeTruthy();
    expect(screen.getByRole("heading", { name: "Ada" })).toBeTruthy();
    expect(screen.getByText("4 candidatos · 7 menciones · 1 ambigüedad")).toBeTruthy();

    fireEvent.change(search, { target: { value: "" } });
    fireEvent.change(type, { target: { value: "ALL" } });
    fireEvent.change(review, { target: { value: "ALL" } });
    fireEvent.change(ambiguity, { target: { value: "ALL" } });
    fireEvent.click(single);
    expect(screen.queryByRole("button", { name: /Lucia/ })).toBeNull();
    expect(screen.getByRole("button", { name: /Mateo/ })).toBeTruthy();
    expect(screen.getByRole("button", { name: /Nora/ })).toBeTruthy();
    expect(screen.getByText("4 candidatos · 7 menciones · 1 ambigüedad")).toBeTruthy();
  });
});

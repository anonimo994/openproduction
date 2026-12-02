// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import App from "./App.js";
import { navigationItems } from "./Navigation.js";
import { EVOLINK_VIDEO_MODELS } from "../../../packages/core/src/domain/evolink-video.js";

const summary = { metadata: { name: "Demo SDS", format: "SDS", created_at: null }, schema_version: "1.0", access_mode: "READ_ONLY", counts: { active_canon: 10, working_drafts: 1, assets: 122, aliases: 4, voices: 2, episodes: 0, scenes: 0, shots: 0 }, warnings: [] as { code: string; message: string; severity: "INFO" | "WARNING" | "ERROR" }[] };
function dataResponse(data: unknown, status = 200) { return new Response(JSON.stringify({ data }), { status, headers: { "content-type": "application/json" } }); }
function errorResponse(code: string, message: string, details?: unknown, status = 409) { return new Response(JSON.stringify({ error: { code, message, details } }), { status, headers: { "content-type": "application/json" } }); }
function setupFetch(handler?: (url: string, init?: RequestInit) => Response | Promise<Response>) {
  document.head.innerHTML = '<meta name="vertoria-token" content="test-runtime-token">';
  sessionStorage.clear();
  const fetchMock = vi.fn((input: RequestInfo | URL, init?: RequestInit) => Promise.resolve(handler?.(String(input), init) ?? dataResponse(null)));
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}
async function openedApp(mode: "READ_ONLY" | "READ_WRITE" = "READ_ONLY", extra?: (url: string, init?: RequestInit) => Response | Promise<Response>) {
  setupFetch(async (url, init) => {
    if (url.endsWith("/project-directory/pick")) return dataResponse({ projectRoot: "C:\\fixtures\\demo" });
    if (url.endsWith("/projects/inspect")) return dataResponse({ project_kind: "NATIVE_VERTORIA", project: { name: "Demo SDS", format: "SDS" } });
    if (url.endsWith("/projects/open")) return dataResponse({ session_id: "session-1", access_mode: mode, project: { name: "Demo SDS", format: "SDS" } }, 201);
    if (url.endsWith("/session-1")) return dataResponse({ ...summary, access_mode: mode });
    if ((url.endsWith("/scenes") || url.endsWith("/shots")) && init?.method !== "POST") {
      const overridden = extra?.(url, init);
      if (overridden) {
        const payload = await overridden;
        if (payload.status !== 200) return payload;
        const body = await payload.clone().json() as { data?: unknown };
        if (body.data !== null && body.data !== undefined) return payload;
      }
      return dataResponse([]);
    }
    const overridden = extra?.(url, init);
    if (overridden) return overridden;
    if (url.endsWith("/assets") || url.endsWith("/video-generation/jobs")) return dataResponse([]);
    return dataResponse(null);
  });
  render(<App />);
  fireEvent.click(await screen.findByRole("button", { name: /Abrir otro proyecto/ }));
  fireEvent.click(await screen.findByRole("button", { name: mode === "READ_WRITE" ? /Lectura y escritura/ : /Solo lectura/ }));
  await screen.findByRole("heading", { name: "Demo SDS" });
}
function navigateToSection(label: string) {
  const nav = within(screen.getByRole("navigation", { name: "Áreas del proyecto" }));
  const areaLabel = label === "Inicio" ? undefined
    : ["Fuentes", "Descubrimiento", "Entidades", "Canon", "Biblia", "Adaptación"].includes(label) ? "Historia"
    : ["Recursos visuales", "Voces"].includes(label) ? "Biblioteca" : "Producción";
  if (!areaLabel) { fireEvent.click(nav.getByRole("button", { name: "Inicio" })); return; }
  const area = nav.getByRole("button", { name: areaLabel });
  if (area.getAttribute("aria-expanded") !== "true") fireEvent.click(area);
  const candidateButtons = nav.getAllByRole("button", { name: label });
  const child = candidateButtons.find((button) => button.classList.contains("nav-subitem"));
  if (!child) throw new Error(`No se encontró la subsección ${label}`);
  fireEvent.click(child);
}

beforeEach(() => { window.history.replaceState({}, "", "/?production=v2"); });
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); document.head.innerHTML = ""; sessionStorage.clear(); summary.warnings = []; });

describe("first Studio UI", () => {
  it("offers project exit only from the Power menu and reuses the existing close flow", async () => {
    await openedApp("READ_ONLY");
    const fetchMock = vi.mocked(fetch);
    expect(screen.queryByRole("button", { name: "Cerrar proyecto" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Cambiar proyecto" })).toBeNull();
    const trigger = screen.getByRole("button", { name: "Salir del proyecto" });
    fireEvent.click(trigger);
    const menu = screen.getByRole("menu", { name: "Acciones para Demo SDS" });
    expect(within(menu).getAllByRole("menuitem").map((item) => item.textContent)).toEqual(["Cambiar proyecto", "Cerrar proyecto"]);
    expect(fetchMock.mock.calls.some(([url, init]) => String(url).endsWith("/projects/session-1") && init?.method === "DELETE")).toBe(false);
    fireEvent.keyDown(document.activeElement ?? trigger, { key: "Escape" });
    expect(screen.queryByRole("menu")).toBeNull();
    expect(document.activeElement).toBe(trigger);

    fireEvent.click(trigger);
    const outsideControl = screen.getByRole("button", { name: "Inicio" });
    fireEvent.pointerDown(outsideControl);
    fireEvent.click(outsideControl);
    expect(screen.queryByRole("menu")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Contraer navegación" }));
    const collapsedTrigger = screen.getByRole("button", { name: "Salir del proyecto" });
    expect(collapsedTrigger.getAttribute("aria-expanded")).toBe("false");

    fireEvent.keyDown(collapsedTrigger, { key: "ArrowDown" });
    expect(screen.getByRole("menuitem", { name: "Cambiar proyecto" })).toBeTruthy();
    expect(document.activeElement).toBe(screen.getByRole("menuitem", { name: "Cambiar proyecto" }));
    fireEvent.keyDown(screen.getByRole("menuitem", { name: "Cambiar proyecto" }), { key: "ArrowDown" });
    expect(document.activeElement).toBe(screen.getByRole("menuitem", { name: "Cerrar proyecto" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Cerrar proyecto" }));
    await waitFor(() => expect(fetchMock.mock.calls.some(([url, init]) => String(url).endsWith("/projects/session-1") && init?.method === "DELETE")).toBe(true));
    expect(await screen.findByRole("button", { name: /Abrir otro proyecto/ })).toBeTruthy();
  });

  it("routes Cambiar proyecto through the existing selector flow while READ_ONLY", async () => {
    await openedApp("READ_ONLY");
    const fetchMock = vi.mocked(fetch);
    fireEvent.click(screen.getByRole("button", { name: "Salir del proyecto" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Cambiar proyecto" }));
    await waitFor(() => expect(fetchMock.mock.calls.some(([url, init]) => String(url).endsWith("/projects/session-1") && init?.method === "DELETE")).toBe(true));
    expect(await screen.findByText("Regresando al selector de proyectos.")).toBeTruthy();
    expect(screen.getByRole("button", { name: /Abrir otro proyecto/ })).toBeTruthy();
  });

  it("shows the experimental video workflow, prepares a manual shot and labels fixture playback as simulation", async () => {
    const asset = { assetId: "CHAR_SAMPLE", displayName: "Sample Character", type: "CHARACTER", canonicalStatus: "ACTIVE_REFERENCE", localPath: "assets/sample.png", previewPath: "assets/sample.png", aliases: [], referencePaths: [] };
    const shot = { shotId: "123e4567-e89b-42d3-a456-426614174000", prompt: "Slow camera move", referenceAssetId: "CHAR_SAMPLE", referencePath: "assets/sample.png", aspectRatio: "16:9", durationSeconds: null, label: "EXPERIMENTAL", createdAt: "2026-10-17T17:00:00.000Z" };
    const job = { jobId: "223e4567-e89b-42d3-a456-426614174000", shotId: shot.shotId, providerId: "local-fixture", modelId: "mdn-flower-playback-fixture", prompt: shot.prompt, referenceAssetIds: ["CHAR_SAMPLE"], aspectRatio: "16:9", durationSeconds: null, status: "SUCCEEDED", outputLocation: ".studio/video-generation/results/223e4567-e89b-42d3-a456-426614174000.mp4", createdAt: shot.createdAt, updatedAt: shot.createdAt, executionKind: "SIMULATION", fixtureSource: "MDN fixture" };
    const image = new Blob(["png"], { type: "image/png" });
    const mp4 = new Blob(["mp4"], { type: "video/mp4" });
    await openedApp("READ_WRITE", (url, init) => {
      if (url.endsWith("/assets")) return dataResponse([asset]);
      if (url.endsWith("/video-generation/models")) return dataResponse([EVOLINK_VIDEO_MODELS[0]]);
      if (url.endsWith("/video-generation/shots")) return dataResponse(init?.method === "POST" ? shot : []);
      if (url.endsWith("/video-generation/jobs")) return dataResponse([]);
      if (url.endsWith("/video-generation/shots/123e4567-e89b-42d3-a456-426614174000/simulate")) return dataResponse(job, 201);
      if (url.endsWith("/video-generation/jobs/223e4567-e89b-42d3-a456-426614174000/result")) return new Response(mp4, { headers: { "content-type": "video/mp4" } });
      if (url.endsWith("/assets/CHAR_SAMPLE/preview")) return new Response(image, { headers: { "content-type": "image/png" } });
      return dataResponse(null);
    });
    const fetchMock=vi.mocked(fetch);
    navigateToSection("Producción");
    expect(await screen.findByRole("heading", { name: "Producción de video" })).toBeTruthy();
    const capabilities = screen.getAllByText(EVOLINK_VIDEO_MODELS[0].name).map(element => element.closest(".video-model-capabilities")).find(Boolean);
    expect(capabilities).toBeTruthy();
    expect(within(capabilities as HTMLElement).getByText(EVOLINK_VIDEO_MODELS[0].note!)).toBeTruthy();
    expect(within(capabilities as HTMLElement).getByText(/Audio nativo:/)).toBeTruthy();
    const aspectSelect = screen.getByRole("combobox", { name: "Proporción del video" }) as HTMLSelectElement;
    expect(aspectSelect.disabled).toBe(false);
    expect([...aspectSelect.options].map((option) => option.value)).toEqual(["16:9", "9:16"]);
    fireEvent.change(aspectSelect, { target: { value: "16:9" } });
    expect(aspectSelect.value).toBe("16:9");
    expect(document.querySelector(".production-viewer-canvas")?.classList.contains("horizontal")).toBe(true);
    fireEvent.change(aspectSelect, { target: { value: "9:16" } });
    expect(document.querySelector(".production-viewer-canvas")?.classList.contains("vertical")).toBe(true);
    fireEvent.change(aspectSelect, { target: { value: "16:9" } });
    expect(screen.getByRole("combobox", { name: "Duración del video" })).toBeTruthy();
    expect(screen.getByRole("combobox", { name: "Resolución del video" })).toBeTruthy();
    expect(screen.getByRole("combobox", { name: "Proporción del video" })).toBeTruthy();
    expect(screen.getByText("SIMULACIÓN LOCAL")).toBeTruthy();
    expect(screen.getByRole("checkbox", { name: "Audio nativo" })).toBeTruthy();
    expect(screen.getByText("Selecciona un recurso en la biblioteca")).toBeTruthy();
    expect(screen.queryByRole("checkbox", { name: /CHAR_SAMPLE/ })).toBeNull();
    const sample = screen.getByRole("button", { name: "Sample Character, CHAR_SAMPLE" });
    expect(sample.getAttribute("aria-pressed")).toBe("false");
    fireEvent.click(sample);
    expect(sample.getAttribute("aria-pressed")).toBe("true");
    fireEvent.change(screen.getByRole("textbox", { name: "Prompt de video" }), { target: { value: "Slow camera move" } });
    fireEvent.click(screen.getByRole("button", { name: /Preparar shot/ }));
    await waitFor(() => expect(fetchMock).toHaveBeenCalledWith(expect.stringContaining("/video-generation/shots"), expect.objectContaining({ method: "POST" })));
    const createShotCall = fetchMock.mock.calls.find(([url, init]) => String(url).endsWith("/video-generation/shots") && init?.method === "POST");
    expect(JSON.parse(String(createShotCall?.[1]?.body))).toMatchObject({ aspectRatio: "16:9", referenceAssetId: "CHAR_SAMPLE" });
    fireEvent.click(await screen.findByRole("button", { name: "Simular localmente" }));
    expect(await screen.findByLabelText("Reproducción del fixture de simulación")).toBeTruthy();
    expect(screen.getByText(/SIMULATION/)).toBeTruthy();
    expect(fetchMock.mock.calls.some(([url]) => String(url).includes("generativelanguage.googleapis.com"))).toBe(false);
  });

  it("shows the connected development server identity in the launcher", async () => {
    setupFetch((url) => url.endsWith("/health") ? dataResponse({ app: "Vertoria", serverVersion: "0.1.0", buildId: "a1b2c3d4e5f6", startedAt: "2026-10-16T14:00:00.000Z", pid: 31415, port: 4780 }) : dataResponse(null));
    render(<App />);
    expect(await screen.findByText("4780 · PID 31415 · a1b2c3d4e5f6")).toBeTruthy();
    expect(screen.getByText("LOCAL ENVIRONMENT").getAttribute("title")).toContain("Started 2026-10-16T14:00:00.000Z");
  });

  it("filters visual references and selects multiple compatible images without modifier keys", async () => {
    const first = { assetId: "CHAR_SAMPLE", displayName: "Sample Character", type: "CHARACTER", canonicalStatus: "ACTIVE_REFERENCE", localPath: "assets/sample.png", previewPath: null, aliases: ["forest_alias"], referencePaths: [] };
    const second = { assetId: "LOC_FOREST", displayName: "Forest Location", type: "LOCATION", canonicalStatus: "ACTIVE_REFERENCE", localPath: "assets/forest.png", previewPath: "assets/forest.png", aliases: ["greenwood"], referencePaths: [] };
    const model = EVOLINK_VIDEO_MODELS.find(item => item.mode === "REFERENCE_TO_VIDEO" && item.submitReady)!;
    await openedApp("READ_WRITE", (url) => url.endsWith("/assets") ? dataResponse([first, second])
      : url.endsWith("/video-generation/models") ? dataResponse([model])
      : dataResponse(null));
    navigateToSection("Producción");
    const search = screen.getByRole("searchbox", { name: "Buscar por nombre, ID o alias" });
    fireEvent.change(search, { target: { value: "greenwood" } });
    const forest = await screen.findByRole("button", { name: "Forest Location, LOC_FOREST" });
    fireEvent.click(forest);
    expect(forest.getAttribute("aria-pressed")).toBe("true");
    fireEvent.change(search, { target: { value: "" } });
    expect(screen.getByRole("button", { name: "Forest Location, LOC_FOREST" }).getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(screen.getByRole("button", { name: "＋ Agregar referencias" }));
    const referenceLibrary = screen.getByRole("group", { name: "Elegir referencias adicionales" });
    expect(within(referenceLibrary).getAllByRole("button")).toHaveLength(2);
    const character = within(referenceLibrary).getByRole("button", { name: "Sample Character, CHAR_SAMPLE" });
    fireEvent.click(character);
    expect(character.getAttribute("aria-pressed")).toBe("true");
    const inspector = screen.getByRole("form", { name: "Inspector del shot" });
    expect(within(inspector).getByText("Sample Character")).toBeTruthy();
    expect(within(inspector).queryByRole("checkbox", { name: /CHAR_SAMPLE/ })).toBeNull();
    expect(within(inspector).getAllByText(/elegidas/i)).toHaveLength(1);
  });

  it("collapses the sidebar and keeps section names available to keyboard users", async () => {
    await openedApp();
    fireEvent.click(screen.getByRole("button", { name: "Contraer navegación" }));
    expect(screen.getByRole("button", { name: "Expandir navegación" }).getAttribute("aria-expanded")).toBe("false");
    navigateToSection("Producción");
    expect(await screen.findByRole("heading", { name: "Producción de video" })).toBeTruthy();
  });

  it("distinguishes an empty Project Bible caused by missing native Sources", async () => {
    await openedApp("READ_ONLY", (url) => url.endsWith("/bible") ? dataResponse({ status: "NOT_GENERATED", notes: { schemaVersion: "1", notes: [] } })
      : url.endsWith("/sources") ? dataResponse([])
      : url.endsWith("/narrative-facts") ? dataResponse({ status: "NOT_EXTRACTED" })
      : url.endsWith("/discovery") ? dataResponse({ status: "NOT_DISCOVERED" })
      : url.endsWith("/entity-extraction") ? dataResponse({ status: "NOT_EXTRACTED" }) : dataResponse(null));
    navigateToSection("Biblia");
    expect(await screen.findByText("No hay fuentes narrativas registradas.")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Ir a Fuentes" }));
    expect(await screen.findByRole("heading", { name: "Fuentes" })).toBeTruthy();
  });

  it("does not show unconfirmed entities when a generated Bible has no confirmed entries", async () => {
    const bible = { status: "READY", bible: { bibleId: "BIB_empty", status: "READY", statistics: { confirmedFacts: 0, openConflicts: 0 }, works: [], entityEntries: [], openConflicts: [], issues: [] }, notes: { schemaVersion: "1", notes: [] } };
    const source = { sourceId: "SRC_test", displayName: "Fuente.md", originalFileName: "Fuente.md", format: "MARKDOWN", relativePath: "00_SOURCES/source.md", byteSize: 1, sha256: "a".repeat(64), encoding: "UTF-8", importedAt: "2026-10-15T00:00:00.000Z" };
    await openedApp("READ_ONLY", (url) => url.endsWith("/bible") ? dataResponse(bible)
      : url.endsWith("/sources") ? dataResponse([source])
      : url.endsWith("/entity-extraction") ? dataResponse({ status: "READY", sourceCount: 1, normalizedSourceCount: 1, extraction: { confirmedEntities: [], candidates: [], mentions: [], ambiguities: [], sourceSnapshots: [] } })
      : url.endsWith("/narrative-facts") ? dataResponse({ status: "NOT_EXTRACTED", confirmedEntityCount: 0 })
      : dataResponse(null));
    navigateToSection("Biblia");
    expect(await screen.findByText("No hay entidades confirmadas para la Biblia.")).toBeTruthy();
    expect(screen.getByText("Revisa los candidatos en Entidades antes de reconstruir la Biblia.")).toBeTruthy();
    expect(screen.queryByRole("button", { name: /candidatos no confirmados/i })).toBeNull();
  });

  it("explains that entity analysis is missing when a generated Bible has Sources but no extraction", async () => {
    const bible = { status: "READY", bible: { bibleId: "BIB_pending", status: "READY", statistics: { confirmedFacts: 0, openConflicts: 0 }, works: [], entityEntries: [], openConflicts: [], issues: [] }, notes: { schemaVersion: "1", notes: [] } };
    const source = { sourceId: "SRC_test", displayName: "Fuente.md", originalFileName: "Fuente.md", format: "MARKDOWN", relativePath: "00_SOURCES/source.md", byteSize: 1, sha256: "a".repeat(64), encoding: "UTF-8", importedAt: "2026-10-15T00:00:00.000Z" };
    await openedApp("READ_ONLY", (url) => url.endsWith("/bible") ? dataResponse(bible)
      : url.endsWith("/sources") ? dataResponse([source])
      : url.endsWith("/entity-extraction") ? dataResponse({ status: "NOT_EXTRACTED", sourceCount: 1, normalizedSourceCount: 1 })
      : url.endsWith("/discovery") ? dataResponse({ status: "NOT_DISCOVERED" })
      : dataResponse(null));
    navigateToSection("Biblia");
    expect(await screen.findByText("No hay entidades analizadas todavía.")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Ir a Descubrimiento" }));
    expect(await screen.findByRole("heading", { name: "Descubrimiento" })).toBeTruthy();
  });

  it("renders the Project Bible as a read-only derived view without exposing paths or raw artifacts", async () => {
    const bible = { status: "READY", bible: { bibleId: "BIB_a", status: "READY", statistics: { confirmedFacts: 1, openConflicts: 0 }, works: [{ workId: "work-a", title: "La casa", sourceIds: ["SRC_hidden"], entityIds: ["123e4567-e89b-42d3-a456-426614174000"], structureSummary: [] }], entityEntries: [{ entityId: "123e4567-e89b-42d3-a456-426614174000", displayName: "Mateo", entityType: "CHARACTER", workIds: ["work-a"], confirmedAliases: [], sourceIds: ["SRC_hidden"], mentionCount: 2, confirmedFacts: [], inferredFacts: [], ambiguousFacts: [], conflictingFacts: [] }], openConflicts: [], issues: [] }, notes: { schemaVersion: "1", notes: [] } };
    await openedApp("READ_ONLY", url => url.endsWith("/bible") ? dataResponse(bible) : url.endsWith("/narrative-facts") ? dataResponse({ status: "NOT_EXTRACTED", confirmedEntityCount: 0 }) : dataResponse(null));
    navigateToSection("Biblia");
    expect(await screen.findByRole("heading", { name: "Biblia del proyecto" })).toBeTruthy();
    expect(await screen.findByRole("heading", { name: "Mateo" })).toBeTruthy();
    expect(screen.getByText(/Notas editoriales/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Generar|reconstruir/i })).toBeNull();
    expect(document.body.textContent).not.toContain("SRC_hidden");
    expect(document.body.textContent).not.toContain("BIB_a");
  });

  it("shows an empty Sources state and hides import in READ_ONLY mode", async () => {
    await openedApp("READ_ONLY", (url) => url.endsWith("/sources") ? dataResponse([]) : dataResponse(null));
    navigateToSection("Fuentes");
    expect(await screen.findByText("No hay fuentes narrativas todavía")).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Importar fuente/ })).toBeNull();
  });

  it("lists and previews existing Sources in READ_ONLY mode without an import action", async () => {
    const source = { sourceId: "SRC_12345678123442348234123456789abc", displayName: "Niños del Sol.txt", originalFileName: "Niños del Sol.txt", format: "TXT", relativePath: "00_SOURCES/originals/SRC_12345678123442348234123456789abc.txt", byteSize: 5, sha256: "a".repeat(64), encoding: "UTF-8", importedAt: "2026-10-08T00:00:00.000Z" };
    await openedApp("READ_ONLY", (url) => url.endsWith("/sources") ? dataResponse([source]) : url.endsWith(`/sources/${source.sourceId}/preview`) ? dataResponse({ sourceId: source.sourceId, content: "Texto conservado.", truncated: false }) : dataResponse(null));
    navigateToSection("Fuentes");
    fireEvent.click(await screen.findByRole("button", { name: /Niños del Sol\.txt/ }));
    expect(await screen.findByText("Texto conservado.")).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Importar fuente/ })).toBeNull();
  });

  it("shows PDF extraction status and page metadata without exposing stored paths", async () => {
    const source = { sourceId: "SRC_12345678123442348234123456789abc", displayName: "Producción.pdf", originalFileName: "Producción.pdf", format: "PDF", relativePath: "00_SOURCES/originals/SRC_12345678123442348234123456789abc.pdf", byteSize: 2048, sha256: "a".repeat(64), encoding: null, importedAt: "2026-10-08T00:00:00.000Z", extraction: { status: "READY", extractor: "PDF", extractorVersion: "pdfjs-dist@6.4.299", extractedTextRelativePath: "00_SOURCES/derived/SRC_12345678123442348234123456789abc.txt", pageLocatorsRelativePath: "00_SOURCES/derived/SRC_12345678123442348234123456789abc.pages.json", extractedAt: "2026-10-08T00:00:00.000Z", pageCount: 2 } };
    await openedApp("READ_ONLY", (url) => url.endsWith("/sources") ? dataResponse([source]) : url.endsWith(`/sources/${source.sourceId}/preview`) ? dataResponse({ sourceId: source.sourceId, content: "Pagina uno\nPagina dos", truncated: false }) : dataResponse(null));
    navigateToSection("Fuentes");
    fireEvent.click(await screen.findByRole("button", { name: /Producción\.pdf/ }));
    expect(await screen.findByText("Texto extraído correctamente")).toBeTruthy();
    expect(screen.getByText(/2 páginas/)).toBeTruthy();
    expect(document.body.textContent).not.toContain("00_SOURCES/derived");
  });

  it("explains image-only PDFs without presenting an empty extraction as success", async () => {
    const source = { sourceId: "SRC_12345678123442348234123456789abc", displayName: "Escaneo.pdf", originalFileName: "Escaneo.pdf", format: "PDF", relativePath: "00_SOURCES/originals/SRC_12345678123442348234123456789abc.pdf", byteSize: 1024, sha256: "a".repeat(64), encoding: null, importedAt: "2026-10-08T00:00:00.000Z", extraction: { status: "NO_TEXT_LAYER", extractor: "PDF", extractorVersion: "pdfjs-dist@6.4.299", extractedTextRelativePath: "00_SOURCES/derived/SRC_12345678123442348234123456789abc.txt", extractedAt: "2026-10-08T00:00:00.000Z", pageCount: 1 } };
    await openedApp("READ_ONLY", (url) => url.endsWith("/sources") ? dataResponse([source]) : url.endsWith(`/sources/${source.sourceId}/preview`) ? dataResponse({ sourceId: source.sourceId, content: "", truncated: false }) : dataResponse(null));
    navigateToSection("Fuentes");
    fireEvent.click(await screen.findByRole("button", { name: /Escaneo\.pdf/ }));
    expect(await screen.findByText("Este PDF no contiene texto extraíble")).toBeTruthy();
    expect(screen.getByText("Se requerirá OCR para procesarlo; OCR no está disponible en esta fase.")).toBeTruthy();
  });

  it("separates normalized reading from a collapsed structural inspector in READ_ONLY", async () => {
    const source = { sourceId: "SRC_12345678123442348234123456789abc", displayName: "Relato.txt", originalFileName: "Relato.txt", format: "TXT", relativePath: "00_SOURCES/originals/source.txt", byteSize: 20, sha256: "a".repeat(64), encoding: "UTF-8", importedAt: "2026-10-08T00:00:00.000Z" };
    const block = { blockId: "NB_12345678123456781234567812345678", sourceId: source.sourceId, ordinal: 1, kind: "PARAGRAPH", startOffset: 0, endOffset: 36, locator: { sourceId: source.sourceId, normalizedStart: 0, normalizedEnd: 36, lineStart: 2, lineEnd: 3 } };
    const writes: string[] = [];
    await openedApp("READ_ONLY", (url, init) => {
      if (url.endsWith("/sources")) return dataResponse([source]);
      if (url.endsWith(`/sources/${source.sourceId}/preview`)) return dataResponse({ sourceId: source.sourceId, content: "Texto original sin cambios.", truncated: false });
      if (url.endsWith(`/sources/${source.sourceId}/normalized`)) { if (init?.method === "POST") writes.push(String(init.method)); return dataResponse({ sourceId: source.sourceId, status: "READY", normalization: { status: "READY", normalizationVersion: "1", generatedAt: "2026-10-08T00:00:00.000Z", blockCount: 1, characterCount: 36 }, content: "Texto normalizado limpio y legible.", truncated: false, structure: { blocks: [block] } }); }
      return dataResponse(null);
    });
    navigateToSection("Fuentes");
    fireEvent.click(await screen.findByRole("button", { name: /Relato\.txt/ }));
    expect(await screen.findByText("Texto original sin cambios.")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Normalizado" }));
    expect(await screen.findByText("Texto normalizado limpio y legible.")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Texto normalizado" }).getAttribute("aria-pressed")).toBe("true");
    expect(screen.queryByText(/Offset/)).toBeNull();
    expect(screen.queryByText(/NB_123/)).toBeNull();
    expect(screen.queryByText(/normalizedStart/)).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Estructura" }));
    const blockSummary = await screen.findByText("PARAGRAPH 1");
    expect(screen.getAllByText("Líneas 2–3").length).toBeGreaterThan(0);
    expect(screen.getByText("Offset 0–36")).toBeTruthy();
    const collapsedBlock = document.querySelector(".structure-block");
    expect(collapsedBlock?.hasAttribute("open")).toBe(false);
    fireEvent.click(blockSummary);
    expect(await screen.findByText("Texto normalizado limpio y legible.")).toBeTruthy();
    expect(screen.queryByText(/"sourceId"\s*:/)).toBeNull();
    fireEvent.click(screen.getByText("Trazabilidad"));
    expect(await screen.findByText(source.sourceId)).toBeTruthy();
    expect(screen.getByText(block.blockId)).toBeTruthy();
    expect(screen.getByText("0–36")).toBeTruthy();
    expect(writes).toEqual([]);
  });

  it("shows a clear empty state for unavailable normalized content", async () => {
    const source = { sourceId: "SRC_12345678123442348234123456789abc", displayName: "Escaneo.pdf", originalFileName: "Escaneo.pdf", format: "PDF", relativePath: "00_SOURCES/originals/source.pdf", byteSize: 20, sha256: "a".repeat(64), encoding: null, importedAt: "2026-10-08T00:00:00.000Z", extraction: { status: "NO_TEXT_LAYER", extractor: "PDF", extractorVersion: "1", extractedAt: "2026-10-08T00:00:00.000Z" } };
    await openedApp("READ_ONLY", (url) => url.endsWith("/sources") ? dataResponse([source]) : url.endsWith(`/sources/${source.sourceId}/preview`) ? dataResponse({ sourceId: source.sourceId, content: "", truncated: false }) : url.endsWith(`/sources/${source.sourceId}/normalized`) ? dataResponse({ sourceId: source.sourceId, status: "UNAVAILABLE", normalization: { status: "UNAVAILABLE", normalizationVersion: "1", generatedAt: "2026-10-08T00:00:00.000Z", unavailableReason: "NO_TEXT_LAYER" } }) : dataResponse(null));
    navigateToSection("Fuentes");
    fireEvent.click(await screen.findByRole("button", { name: /Escaneo\.pdf/ }));
    expect(await screen.findByText("Este PDF no contiene texto extraíble")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Normalizado" }));
    expect(await screen.findByText("No hay contenido normalizado disponible")).toBeTruthy();
    expect(screen.getByText("No disponible")).toBeTruthy();
  });

  it("imports a source, shows it in the list and renders a read-only text preview", async () => {
    const source = { sourceId: "SRC_12345678123442348234123456789abc", displayName: "Capítulo 01.md", originalFileName: "Capítulo 01.md", format: "MARKDOWN", relativePath: "00_SOURCES/originals/SRC_12345678123442348234123456789abc.md", byteSize: 12, sha256: "a".repeat(64), encoding: "UTF-8", importedAt: "2026-10-08T00:00:00.000Z" };
    let imported = false;
    setupFetch(async (url, init) => {
      if (url.endsWith("/project-directory/pick")) return dataResponse({ projectRoot: "C:\\fixtures\\demo" });
      if (url.endsWith("/projects/inspect")) return dataResponse({ project_kind: "NATIVE_VERTORIA", project: { name: "Demo SDS", format: "SDS" } });
      if (url.endsWith("/projects/open")) return dataResponse({ session_id: "session-1", access_mode: "READ_WRITE", project: { name: "Demo SDS", format: "SDS" } }, 201);
      if (url.endsWith("/session-1")) return dataResponse({ ...summary, access_mode: "READ_WRITE" });
      if (url.endsWith("/source-file/pick")) return dataResponse({ sourcePath: "C:\\fixture\\Capítulo 01.md" });
      if (url.endsWith("/sources") && init?.method === "POST") { imported = true; return dataResponse({ status: "IMPORTED", source }, 201); }
      if (url.endsWith("/sources") && init?.method !== "POST") return dataResponse(imported ? [source] : []);
      if (url.endsWith(`/sources/${source.sourceId}/preview`)) return dataResponse({ sourceId: source.sourceId, content: "# Capítulo\nTexto original.", truncated: true });
      if (url.endsWith("/scenes") || url.endsWith("/shots")) return dataResponse([]);
      return dataResponse(null);
    });
    render(<App />);
    fireEvent.click(await screen.findByRole("button", { name: /Abrir otro proyecto/ }));
    fireEvent.click(await screen.findByRole("button", { name: /Lectura y escritura/ }));
    await screen.findByRole("heading", { name: "Demo SDS" });
    navigateToSection("Fuentes");
    fireEvent.click(await screen.findByRole("button", { name: /Importar fuente/ }));
    fireEvent.click(await screen.findByRole("button", { name: /Capítulo 01\.md/ }));
    expect(await screen.findByText(/Texto original\./)).toBeTruthy();
    expect(screen.getByText(/Vista previa truncada/).textContent).toContain("Vista previa truncada");
    expect(screen.queryByText("C:\\fixture\\Capítulo 01.md")).toBeNull();
  });

  it("shows invalid-encoding feedback without exposing raw errors", async () => {
    await openedApp("READ_WRITE", (url, init) => {
      if (url.endsWith("/sources") && init?.method !== "POST") return dataResponse([]);
      if (url.endsWith("/source-file/pick")) return dataResponse({ sourcePath: "C:\\fixture\\duplicado.txt" });
      if (url.endsWith("/sources") && init?.method === "POST") return errorResponse("INVALID_TEXT_ENCODING", "raw decoder stack", { stack: "secret stack" }, 400);
      return dataResponse(null);
    });
    navigateToSection("Fuentes");
    fireEvent.click(await screen.findByRole("button", { name: /Importar fuente/ }));
    expect((await screen.findByRole("alert")).textContent).toContain("No se reconoce una codificación de texto compatible");
    expect(screen.queryByText(/raw decoder stack|secret stack/)).toBeNull();
  });

  it("shows a clear non-error message when a source is already imported", async () => {
    const source = { sourceId: "SRC_12345678123442348234123456789abc", displayName: "Niños.txt", originalFileName: "Niños.txt", format: "TXT", relativePath: "00_SOURCES/originals/SRC_12345678123442348234123456789abc.txt", byteSize: 5, sha256: "a".repeat(64), encoding: "UTF-8", importedAt: "2026-10-08T00:00:00.000Z" };
    let listed = false;
    await openedApp("READ_WRITE", (url, init) => {
      if (url.endsWith("/sources") && init?.method === "POST") { listed = true; return dataResponse({ status: "ALREADY_IMPORTED", source }, 201); }
      if (url.endsWith("/sources")) return dataResponse(listed ? [source] : []);
      if (url.endsWith("/source-file/pick")) return dataResponse({ sourcePath: "C:\\fixture\\Niños.txt" });
      return dataResponse(null);
    });
    navigateToSection("Fuentes");
    fireEvent.click(await screen.findByRole("button", { name: /Importar fuente/ }));
    expect(await screen.findByText(/Esta fuente ya estaba importada/)).toBeTruthy();
    expect(screen.queryByText("C:\\fixture\\Niños.txt")).toBeNull();
  });

  it("shows the launcher actions and a clean empty recent-project state", async () => {
    setupFetch((url) => url.endsWith("/recent-projects") ? dataResponse([]) : url.endsWith("/last-project") ? dataResponse(null) : dataResponse(null));
    render(<App />);
    expect(await screen.findByRole("button", { name: /Crear proyecto/ })).toBeTruthy();
    expect(screen.getByRole("heading", { name: "Últimos proyectos" })).toBeTruthy();
    expect(screen.getByText("Todavía no hay proyectos recientes.")).toBeTruthy();
    expect(screen.getByRole("button", { name: /Abrir otro proyecto/ })).toBeTruthy();
  });

  it("renders semantic outline icons for the existing navigation routes", async () => {
    await openedApp();
    const nav = within(screen.getByRole("navigation", { name: "Áreas del proyecto" }));
    expect(nav.getAllByRole("button")).toHaveLength(4);
    expect(nav.getByText("Mundo").closest(".nav-area-pending")?.getAttribute("aria-disabled")).toBe("true");
    expect(nav.getByText("Configuración").closest(".nav-area-pending")?.getAttribute("aria-disabled")).toBe("true");
    expect(nav.queryByRole("button", { name: "Mundo" })).toBeNull();
    expect(nav.getByRole("button", { name: "Inicio" }).getAttribute("aria-current")).toBe("page");
    fireEvent.click(nav.getByRole("button", { name: "Historia" }));
    expect(nav.getByRole("button", { name: "Historia" }).getAttribute("aria-expanded")).toBe("true");
    for (const item of navigationItems.filter((entry) => ["sources", "discovery", "entities", "canon", "bible", "adaptation"].includes(entry.id))) {
      const button = nav.getByRole("button", { name: item.label });
      expect(button.querySelector(".nav-icon svg")?.getAttribute("viewBox")).toBe("0 0 24 24");
      expect(button.querySelector(".nav-icon svg")?.getAttribute("aria-hidden")).toBe("true");
    }
    fireEvent.click(nav.getByRole("button", { name: "Historia" }));
    expect(nav.queryByRole("button", { name: "Canon" })).toBeNull();
    navigateToSection("Producción");
    expect(await screen.findByRole("heading", { name: "Producción de video" })).toBeTruthy();
    expect(nav.getAllByRole("button", { name: "Producción" }).find((button) => button.classList.contains("nav-subitem"))?.getAttribute("aria-current")).toBe("page");
    const productionSublist = document.getElementById("nav-area-production");
    const productionNavigationText = productionSublist?.textContent ?? "";
    expect(productionNavigationText.indexOf("Generación")).toBeLessThan(productionNavigationText.indexOf("Video"));
    expect(nav.getByText("Mundo").closest(".nav-area-pending")?.getAttribute("aria-disabled")).toBe("true");
  });

  it("keeps collapsed navigation centered and exposes full-name tooltips on focus", async () => {
    await openedApp();
    fireEvent.click(screen.getByRole("button", { name: "Contraer navegación" }));
    const nav = within(screen.getByRole("navigation", { name: "Áreas del proyecto" }));
    const production = nav.getByRole("button", { name: "Producción" });
    expect(production.querySelector(".nav-icon svg")).toBeTruthy();
    production.focus();
    expect(production.querySelector('[role="tooltip"]')?.textContent).toBe("Producción");
    fireEvent.click(production);
    expect(screen.getByRole("button", { name: "Contraer navegación" }).getAttribute("aria-expanded")).toBe("true");
    expect(nav.getAllByRole("button", { name: "Producción" }).some((button) => button.classList.contains("nav-subitem"))).toBe(true);
  });

  it("shows every recent when there are five and hides Show More", async () => {
    const recents = Array.from({ length: 5 }, (_, index) => ({ projectId: `recent-${index}`, displayName: `Recent ${index}`, projectRoot: `C:\\stories\\${index}`, lastOpenedAt: new Date(Date.UTC(2026, 9, 8 - index, 12)).toISOString(), projectKind: "NATIVE_VERTORIA", availability: "AVAILABLE" }));
    setupFetch((url) => url.endsWith("/recent-projects") ? dataResponse(recents) : dataResponse(null));
    render(<App />);
    const region = await screen.findByRole("region", { name: "Últimos proyectos" });
    for (let index = 0; index < 5; index++) expect(within(region).getByRole("button", { name: new RegExp(`Recent ${index}`) })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Mostrar más" })).toBeNull();
  });

  it("shows missing recent projects as unavailable and lets the user remove them", async () => {
    let removed = "";
    let recents = [{ projectId: "moved-1", displayName: "Moved story", projectRoot: "C:\\old\\story", lastOpenedAt: "2026-10-08T12:00:00.000Z", projectKind: "UNSUPPORTED", availability: "MISSING" as const }];
    setupFetch((url, init) => {
      if (url.endsWith("/recent-projects")) return dataResponse(recents);
      if (url.endsWith("/last-project")) return dataResponse(null);
      if (url.endsWith("/recent-projects/moved-1") && init?.method === "DELETE") { removed = url; recents = []; return dataResponse({ removed: true }); }
      return dataResponse(null);
    });
    render(<App />);
    expect(await screen.findByText(/no está disponible en esta ubicación/i)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Quitar de recientes" }));
    await waitFor(() => expect(removed).toContain("moved-1"));
    await waitFor(() => expect(screen.queryByRole("button", { name: /Moved story/ })).toBeNull());
  });

  it("shows up to five recents by default and expands/collapses the rest without panel scrolling", async () => {
    const recents = Array.from({ length: 7 }, (_, index) => ({ projectId: `native-${index}`, displayName: `Native ${index}`, projectRoot: `C:\\stories\\${index}`, lastOpenedAt: new Date(Date.UTC(2026, 9, 8 - index, 12)).toISOString(), projectKind: "NATIVE_VERTORIA", availability: "AVAILABLE" }));
    setupFetch((url) => url.endsWith("/recent-projects") ? dataResponse(recents) : dataResponse(null));
    render(<App />);
    const region = await screen.findByRole("region", { name: "Últimos proyectos" });
    expect(within(region).getByRole("button", { name: /Native 0/ })).toBeTruthy();
    expect(within(region).getByRole("button", { name: /Native 4/ })).toBeTruthy();
    expect(within(region).queryByRole("button", { name: /Native 5/ })).toBeNull();
    expect(screen.getByRole("button", { name: "Mostrar más" })).toBeTruthy();
    expect(region.style.maxHeight).toBe("");
    expect(region.style.overflowY).toBe("");
    fireEvent.click(screen.getByRole("button", { name: "Mostrar más" }));
    expect(within(region).getByRole("button", { name: /Native 6/ })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Mostrar menos" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Mostrar menos" }));
    expect(within(region).queryByRole("button", { name: /Native 5/ })).toBeNull();
  });

  it.each(["NATIVE_VERTORIA", "LEGACY_SDS"] as const)("removes a %s recent through its options menu", async (projectKind) => {
    const projectId = projectKind === "NATIVE_VERTORIA" ? "native-recent" : "legacy-recent";
    const displayName = projectKind === "NATIVE_VERTORIA" ? "Native story" : "Legacy story";
    let recents = [{ projectId, displayName, projectRoot: `C:\\stories\\${projectId}`, lastOpenedAt: "2026-10-08T12:00:00.000Z", projectKind, availability: "AVAILABLE" }];
    let removedPath = "";
    setupFetch((url, init) => {
      if (url.endsWith("/recent-projects")) return dataResponse(recents);
      if (url.endsWith(`/recent-projects/${projectId}`) && init?.method === "DELETE") { removedPath = url; recents = []; return dataResponse({ removed: true }); }
      return dataResponse(null);
    });
    render(<App />);
    const project = await screen.findByRole("button", { name: new RegExp(displayName) });
    expect(project.textContent).toContain(projectKind === "NATIVE_VERTORIA" ? "OPENPRODUCTION · EDITABLE" : "LEGACY · SOLO LECTURA");
    fireEvent.click(screen.getByLabelText(`Opciones para ${displayName}`));
    expect(screen.getByRole("button", { name: "Quitar de recientes" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Eliminar proyecto" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Quitar de recientes" }));
    await waitFor(() => expect(removedPath).toContain(projectId));
    await waitFor(() => expect(screen.queryByRole("button", { name: new RegExp(displayName) })).toBeNull());
    expect(await screen.findByText(/El proyecto y sus archivos permanecen en su ubicación/)).toBeTruthy();
  });

  it("does not show a permanent access-mode selector on the launcher", async () => {
    setupFetch(); render(<App />);
    await screen.findByRole("button", { name: /Abrir otro proyecto/ });
    expect(screen.queryByLabelText("Modo de acceso")).toBeNull();
    expect(screen.queryByRole("button", { name: /Continuar último proyecto/ })).toBeNull();
  });

  it("opens a native recent with a fresh mode choice instead of reusing its former mode", async () => {
    let opened: unknown;
    setupFetch((url, init) => {
      if (url.endsWith("/recent-projects")) return dataResponse([{ projectId: "native-1", displayName: "Native story", projectRoot: "C:\\stories\\native", lastOpenedAt: "2026-10-08T12:00:00.000Z", lastAccessMode: "READ_ONLY", projectKind: "NATIVE_VERTORIA", availability: "AVAILABLE" }]);
      if (url.endsWith("/projects/inspect")) return dataResponse({ project_kind: "NATIVE_VERTORIA", project: { name: "Native story", format: "SDS" } });
      if (url.endsWith("/projects/open")) { opened = JSON.parse(String(init?.body)); return dataResponse({ session_id: "native-session", access_mode: "READ_WRITE", project: { name: "Native story", format: "SDS" } }, 201); }
      if (url.endsWith("/native-session")) return dataResponse({ ...summary, metadata: { ...summary.metadata, name: "Native story" }, access_mode: "READ_WRITE" });
      return dataResponse(null);
    });
    render(<App />);
    fireEvent.click(await screen.findByRole("button", { name: /Native story/ }));
    expect(await screen.findByRole("dialog", { name: "Abrir proyecto" })).toBeTruthy();
    expect(screen.getByRole("button", { name: /Lectura y escritura/ })).toBeTruthy();
    expect(screen.getByRole("button", { name: /Solo lectura/ })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /Lectura y escritura/ }));
    await screen.findByRole("heading", { name: "Native story" });
    expect(opened).toEqual({ projectRoot: "C:\\stories\\native", mode: "READ_WRITE" });
  });

  it("offers legacy read-only and no direct write, and closes the mode dialog with Escape", async () => {
    setupFetch((url) => url.endsWith("/recent-projects") ? dataResponse([{ projectId: "legacy-1", displayName: "Legacy story", projectRoot: "C:\\stories\\legacy", lastOpenedAt: "2026-10-08T12:00:00.000Z", projectKind: "LEGACY_SDS", availability: "AVAILABLE" }])
      : url.endsWith("/projects/inspect") ? dataResponse({ project_kind: "LEGACY_SDS", project: { name: "Legacy story", format: "SDS" } }) : dataResponse(null));
    render(<App />);
    fireEvent.click(await screen.findByRole("button", { name: /Legacy story/ }));
    expect(await screen.findByRole("dialog", { name: "Abrir proyecto" })).toBeTruthy();
    expect(screen.getByRole("button", { name: /Abrir en solo lectura/ })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Lectura y escritura" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /Crear copia editable en OpenProduction/ }));
    expect(await screen.findByRole("heading", { name: "Crear copia editable" })).toBeTruthy();
    expect(screen.getByLabelText("Ubicación de destino")).toBeTruthy();
    expect(screen.getByLabelText("Nombre de carpeta")).toBeTruthy();
    fireEvent.keyDown(window, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it("creates a project through the authenticated API from the launcher", async () => {
    let sent: Record<string, unknown> | undefined;
    setupFetch((url, init) => {
      if (url.endsWith("/projects") && init?.method === "POST") { sent = JSON.parse(String(init.body)); return dataResponse({ session_id: "created-1", access_mode: "READ_WRITE", project: { name: "Niños del Sol", format: "SDS" }, created_project: {} }, 201); }
      if (url.endsWith("/created-1")) return dataResponse({ ...summary, metadata: { ...summary.metadata, name: "Niños del Sol" }, access_mode: "READ_WRITE" });
      return dataResponse(null);
    });
    render(<App />);
    fireEvent.click(await screen.findByRole("button", { name: /Crear proyecto/ }));
    fireEvent.change(screen.getByLabelText("Nombre del proyecto"), { target: { value: "Niños del Sol" } });
    fireEvent.change(screen.getByLabelText("Ubicación"), { target: { value: "C:\\Producción" } });
    fireEvent.click(screen.getByRole("button", { name: "Crear proyecto" }));
    expect(await screen.findByRole("heading", { name: "Niños del Sol" })).toBeTruthy();
    expect(sent).toEqual({ displayName: "Niños del Sol", parentDirectory: "C:\\Producción", folderName: "Niños del Sol" });
  });

  it("renders empty new-project collections as calm empty states", async () => {
    await openedApp("READ_WRITE", (url) => url.endsWith("/canon") ? dataResponse({ chapters: [] }) : url.endsWith("/assets") || url.endsWith("/voices") || url.endsWith("/episodes") ? dataResponse([]) : dataResponse(null));
    navigateToSection("Canon");
    expect(await screen.findByText("No hay capítulos todavía")).toBeTruthy();
    navigateToSection("Recursos visuales");
    expect(await screen.findByText("No hay assets todavía")).toBeTruthy();
    navigateToSection("Voces");
    expect(await screen.findByText("No hay voces todavía")).toBeTruthy();
    navigateToSection("Producción");
    fireEvent.click(screen.getByRole("button", { name: "Episodios y escenas" }));
    expect(await screen.findByText("Aún no hay episodios")).toBeTruthy();
  });

  it("starts without a permanent access-mode selector or project-root persistence", async () => {
    setupFetch(); render(<App />);
    await screen.findByRole("button", { name: /Abrir otro proyecto/ });
    expect(screen.queryByLabelText("Modo de acceso")).toBeNull();
    expect(localStorage.length).toBe(0);
  });

  it("fills the project root from the authenticated native directory-picker API without persisting it", async () => {
    setupFetch((url) => url.endsWith("/project-directory/pick") ? dataResponse({ projectRoot: "C:\\fixtures\\browse-me" }) : url.endsWith("/projects/inspect") ? dataResponse({ project_kind: "NATIVE_VERTORIA", project: { name: "Browse story", format: "SDS" } }) : dataResponse(null));
    render(<App />);
    fireEvent.click(await screen.findByRole("button", { name: /Abrir otro proyecto/ }));
    expect(await screen.findByRole("dialog", { name: "Abrir proyecto" })).toBeTruthy();
    expect(screen.getByText("C:\\fixtures\\browse-me")).toBeTruthy();
    expect(sessionStorage.getItem("vertoria-project-root")).toBeNull();
    expect(localStorage.length).toBe(0);
  });

  it("fills the new-project parent from picker output, clears busy, previews the target, and enables Create", async () => {
    let resolvePicker!: (response: Response) => void;
    setupFetch((url) => url.endsWith("/project-directory/pick") ? new Promise<Response>((resolve) => { resolvePicker = resolve; }) : dataResponse(null));
    render(<App />); fireEvent.click(await screen.findByRole("button", { name: /Crear proyecto/ }));
    fireEvent.change(screen.getByLabelText("Nombre del proyecto"), { target: { value: "Prueba" } });
    const create = screen.getByRole("button", { name: "Crear proyecto" }) as HTMLButtonElement;
    expect(create.disabled).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Explorar..." }));
    expect((screen.getByRole("button", { name: "Explorar..." }) as HTMLButtonElement).disabled).toBe(true);
    await act(async () => { resolvePicker(dataResponse({ projectRoot: "C:\\Producción" })); });
    expect((screen.getByLabelText("Ubicación") as HTMLInputElement).value).toBe("C:\\Producción");
    expect(screen.getByText("Se creará en: C:\\Producción\\Prueba")).toBeTruthy();
    expect((screen.getByRole("button", { name: "Crear proyecto" }) as HTMLButtonElement).disabled).toBe(false);
  });

  it("preserves the current parent on picker cancellation and clears busy", async () => {
    setupFetch((url) => url.endsWith("/project-directory/pick") ? dataResponse({ projectRoot: null }) : dataResponse(null));
    render(<App />); fireEvent.click(await screen.findByRole("button", { name: /Crear proyecto/ }));
    fireEvent.change(screen.getByLabelText("Nombre del proyecto"), { target: { value: "Prueba" } });
    fireEvent.change(screen.getByLabelText("Ubicación"), { target: { value: "C:\\Anterior" } });
    fireEvent.click(screen.getByRole("button", { name: "Explorar..." }));
    await waitFor(() => expect((screen.getByRole("button", { name: "Explorar..." }) as HTMLButtonElement).disabled).toBe(false));
    expect((screen.getByLabelText("Ubicación") as HTMLInputElement).value).toBe("C:\\Anterior");
    expect((screen.getByRole("button", { name: "Crear proyecto" }) as HTMLButtonElement).disabled).toBe(false);
  });

  it("shows a short picker error, clears busy, and keeps manual location entry available", async () => {
    setupFetch((url) => url.endsWith("/project-directory/pick") ? Promise.reject(new Error("native stderr details")) : dataResponse(null));
    render(<App />); fireEvent.click(await screen.findByRole("button", { name: /Crear proyecto/ }));
    fireEvent.change(screen.getByLabelText("Nombre del proyecto"), { target: { value: "Prueba" } });
    fireEvent.click(screen.getByRole("button", { name: "Explorar..." }));
    expect((await screen.findByRole("alert")).textContent).toContain("No fue posible abrir el explorador de Windows.");
    expect(screen.getByRole("alert").textContent).not.toContain("native stderr details");
    expect((screen.getByRole("button", { name: "Explorar..." }) as HTMLButtonElement).disabled).toBe(false);
    fireEvent.change(screen.getByLabelText("Ubicación"), { target: { value: "C:\\Manual" } });
    expect((screen.getByRole("button", { name: "Crear proyecto" }) as HTMLButtonElement).disabled).toBe(false);
  });

  it("keeps the launcher after modern picker failure and offers retry or cancel", async () => {
    let attempts = 0;
    setupFetch((url) => url.endsWith("/project-directory/pick") ? (attempts++, Promise.reject(new Error("picker failure"))) : dataResponse(null));
    render(<App />);
    fireEvent.click(await screen.findByRole("button", { name: /Abrir otro proyecto/ }));
    expect(await screen.findByText("No fue posible abrir el explorador de Windows.")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Reintentar" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Reintentar" }));
    await waitFor(() => expect(attempts).toBe(2));
    expect(screen.getByRole("button", { name: /Abrir otro proyecto/ })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Cancelar" }));
    expect(screen.queryByText("No fue posible abrir el explorador de Windows.")).toBeNull();
    expect(screen.getByRole("button", { name: /Crear proyecto/ })).toBeTruthy();
  });

  it("renders centered launcher actions with an accessible recent-project list", async () => {
    setupFetch(); render(<App />);
    await screen.findByRole("button", { name: /Abrir otro proyecto/ });
    expect(screen.getByRole("button", { name: /Crear proyecto/ })).toBeTruthy();
    expect(screen.getByRole("region", { name: "Últimos proyectos" })).toBeTruthy();
    expect(document.querySelector(".welcome-panel")).toBeTruthy();
  });

  it("shows every project warning with severity distinctions", async () => {
    summary.warnings = Array.from({ length: 7 }, (_, index) => ({ code: `DIAGNOSTIC_${index}`, message: `Diagnostic ${index}`, severity: index === 0 ? "INFO" as const : index === 1 ? "ERROR" as const : "WARNING" as const }));
    await openedApp();
    await screen.findByText("Diagnostic 6");
    for (let index = 0; index < 7; index++) expect(screen.getByText(`Diagnostic ${index}`)).toBeTruthy();
    expect(screen.getByText("INFO")).toBeTruthy();
    expect(screen.getByText("ERROR")).toBeTruthy();
    expect(document.querySelector(".warning-list")).toBeTruthy();
  });

  it("opens a project, shows overview counts and stores only the session identifier", async () => {
    await openedApp();
    expect(await screen.findByText("122", { selector: ".metric-card strong" })).toBeTruthy();
    expect(screen.getByText("10", { selector: ".metric-card strong" })).toBeTruthy();
    expect(sessionStorage.getItem("vertoria-session-id")).toBe("session-1");
    expect(sessionStorage.getItem("vertoria-token")).toBeNull();
  });

  it("auto-dismisses only the Proyecto abierto notice after three seconds", async () => {
    await openedApp();
    const notice = screen.getByText("Proyecto abierto.").closest(".project-open-toast");
    expect(notice?.getAttribute("aria-live")).toBe("polite");
    expect(notice?.getAttribute("role")).toBe("status");
    expect(notice?.contains(document.activeElement)).toBe(false);
    await act(async () => { await new Promise(resolve => window.setTimeout(resolve, 3100)); });
    expect(screen.queryByText("Proyecto abierto.")).toBeNull();
  });

  it("lets a user dismiss the Proyecto abierto notice manually", async () => {
    await openedApp();
    const notice = screen.getByText("Proyecto abierto.").closest(".project-open-toast");
    expect(notice).toBeTruthy();
    fireEvent.click(within(notice as HTMLElement).getByRole("button", { name: "Cerrar aviso" }));
    expect(screen.queryByText("Proyecto abierto.")).toBeNull();
  });

  it("hides production mutations in READ_ONLY mode", async () => {
    await openedApp(); navigateToSection("Producción"); fireEvent.click(screen.getByRole("button", { name: "Episodios y escenas" }));
    expect(await screen.findByText("READ ONLY · EDICIÓN DESACTIVADA")).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Nuevo episodio/ })).toBeNull();
  });

  it("supports asset search, detail inspection and alias resolution", async () => {
    const asset = { assetId: "CHAR_MAIN", displayName: "Main Character", type: "character", canonicalStatus: "ACTIVE", localPath: "characters/main.json", previewPath: null, aliases: ["hero"], referencePaths: [] };
    await openedApp("READ_ONLY", (url) => url.endsWith("/assets") ? dataResponse([asset]) : url.endsWith("/assets/hero") ? dataResponse({ ...asset, resolved_from_alias: "hero" }) : dataResponse(null));
    navigateToSection("Recursos visuales");
    fireEvent.change(await screen.findByLabelText("Buscar assets"), { target: { value: "Main" } });
    fireEvent.click(screen.getByRole("button", { name: /Main Character/ }));
    expect(screen.getByText("CHAR_MAIN", { selector: "p" })).toBeTruthy();
    fireEvent.change(screen.getByLabelText("Alias o ID canónico"), { target: { value: "hero" } });
    fireEvent.click(screen.getByRole("button", { name: "Resolver" }));
    expect(await screen.findByText("Main Character", { selector: ".resolved-result strong" })).toBeTruthy();
    expect(screen.getAllByText("Resuelto desde alias: hero")).toHaveLength(2);
  });

  it("renders canon entries without exposing editing controls", async () => {
    await openedApp("READ_ONLY", (url) => url.endsWith("/canon/CH001/content") ? dataResponse({ chapter_id: "CH001", title: "Chapter One", status: "ACTIVE_CANON", content: "Chapter text" }) : url.endsWith("/canon") ? dataResponse({ chapters: [{ chapter_id: "CH001", status: "ACTIVE_CANON", active_canon: true, record_kind: "chapter", path: "canon/CH001.md" }] }) : dataResponse(null));
    navigateToSection("Canon");
    fireEvent.click(await screen.findByRole("button", { name: "CH001" }));
    expect(await screen.findByText("Chapter text")).toBeTruthy();
    expect(screen.getByRole("heading", { name: "Chapter One" })).toBeTruthy();
    expect(screen.getAllByText("READ ONLY").length).toBeGreaterThan(1);
  });

  it("shows a selected asset preview through an authenticated media request", async () => {
    vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:asset-preview");
    const revoke = vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => undefined);
    const asset = { assetId: "CHAR_MAIN", displayName: "Main Character", type: "CHARACTER", canonicalStatus: "ACTIVE", localPath: "characters/main.png", previewPath: "characters/main.png", aliases: [], referencePaths: [] };
    await openedApp("READ_ONLY", (url) => url.endsWith("/assets/CHAR_MAIN/preview") ? new Response(new Uint8Array([1, 2, 3]), { status: 200, headers: { "content-type": "image/png" } }) : url.endsWith("/assets") ? dataResponse([asset]) : dataResponse(null));
    navigateToSection("Recursos visuales");
    fireEvent.click(await screen.findByRole("button", { name: /Main Character/ }));
    expect((await screen.findByRole("img", { name: "Referencia visual de Main Character" })).getAttribute("src")).toBe("blob:asset-preview");
    const mediaCall = vi.mocked(fetch).mock.calls.find(([input]) => String(input).endsWith("/assets/CHAR_MAIN/preview"));
    expect(new Headers(mediaCall?.[1]?.headers).get("X-Vertoria-Token")).toBe("test-runtime-token");
    expect(URL.createObjectURL).toHaveBeenCalledWith(expect.objectContaining({ type: "image/png" }));
    fireEvent.error(screen.getByRole("img", { name: "Referencia visual de Main Character" }));
    expect(await screen.findByText("No fue posible decodificar la referencia visual.")).toBeTruthy();
    expect(revoke).toHaveBeenCalledWith("blob:asset-preview");
  });

  it("renders registered voices", async () => {
    await openedApp("READ_ONLY", (url) => url.endsWith("/voices") ? dataResponse([{ assetId: "VOICE_GAL_HUM", status: "CURRENT_REFERENCE", scope: "FORM_HUMAN", operationalPath: null }]) : dataResponse(null));
    navigateToSection("Voces");
    expect(await screen.findByText("VOICE_GAL_HUM")).toBeTruthy();
    expect(screen.getByText("FORM_HUMAN")).toBeTruthy();
  });

  it("shows native audio controls when the selected voice has a reference", async () => {
    vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:voice-audio");
    const revoke = vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => undefined);
    const voice = { assetId: "VOICE_GAL_HUM", status: "CURRENT_REFERENCE", scope: "FORM_HUMAN", operationalPath: "audio/voice.wav" };
    await openedApp("READ_ONLY", (url) => url.endsWith("/voices/VOICE_GAL_HUM/audio") ? new Response(new Uint8Array([1, 2, 3]), { status: 200, headers: { "content-type": "audio/wav" } }) : url.endsWith("/voices") ? dataResponse([voice]) : dataResponse(null));
    navigateToSection("Voces");
    fireEvent.click(await screen.findByRole("button", { name: /VOICE_GAL_HUM/ }));
    expect(await screen.findByRole("button", { name: /VOICE_GAL_HUM/ })).toBeTruthy();
    expect(await screen.findByText("VOICE REFERENCE")).toBeTruthy();
    expect(document.querySelector("audio[controls]")?.getAttribute("src")).toBe("blob:voice-audio");
    const mediaCall = vi.mocked(fetch).mock.calls.find(([input]) => String(input).endsWith("/voices/VOICE_GAL_HUM/audio"));
    expect(new Headers(mediaCall?.[1]?.headers).get("X-Vertoria-Token")).toBe("test-runtime-token");
    expect(URL.createObjectURL).toHaveBeenCalledWith(expect.objectContaining({ type: "audio/wav" }));
    fireEvent.error(document.querySelector("audio")!);
    expect(await screen.findByText("No fue posible reproducir esta referencia de audio.")).toBeTruthy();
    expect(revoke).toHaveBeenCalledWith("blob:voice-audio");
  });

  it("revokes asset and voice object URLs when their views unmount", async () => {
    vi.spyOn(URL, "createObjectURL").mockReturnValueOnce("blob:asset-cleanup").mockReturnValueOnce("blob:voice-cleanup");
    const revoke = vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => undefined);
    const asset = { assetId: "CHAR_MAIN", displayName: "Main Character", type: "CHARACTER", canonicalStatus: "ACTIVE", localPath: "characters/main.png", previewPath: "characters/main.png", aliases: [], referencePaths: [] };
    const voice = { assetId: "VOICE_GAL_HUM", status: "CURRENT_REFERENCE", scope: "FORM_HUMAN", operationalPath: "audio/voice.wav" };
    await openedApp("READ_ONLY", (url) => url.endsWith("/assets/CHAR_MAIN/preview")
      ? new Response(new Uint8Array([137, 80, 78, 71]), { status: 200, headers: { "content-type": "image/png" } })
      : url.endsWith("/voices/VOICE_GAL_HUM/audio")
        ? new Response(new Uint8Array([82, 73, 70, 70]), { status: 200, headers: { "content-type": "audio/wav" } })
        : url.endsWith("/assets") ? dataResponse([asset])
          : url.endsWith("/voices") ? dataResponse([voice]) : dataResponse(null));

    navigateToSection("Recursos visuales");
    fireEvent.click(await screen.findByRole("button", { name: /Main Character/ }));
    await screen.findByRole("img", { name: "Referencia visual de Main Character" });
    navigateToSection("Voces");
    expect(revoke).toHaveBeenCalledWith("blob:asset-cleanup");

    fireEvent.click(await screen.findByRole("button", { name: /VOICE_GAL_HUM/ }));
    await waitFor(() => expect(document.querySelector("audio[controls]")).not.toBeNull());
    navigateToSection("Inicio");
    expect(revoke).toHaveBeenCalledWith("blob:voice-cleanup");
  });

  it("creates an episode through the application API with its selected status", async () => {
    let sent: Record<string, unknown> | undefined;
    const episode = { id: "ep-1", code: "EP01", title: "Pilot", description: "Opening", status: "ACTIVE", version: 1 };
    await openedApp("READ_WRITE", (url, init) => {
      if (url.endsWith("/episodes") && init?.method === "POST") { sent = JSON.parse(String(init.body)); return dataResponse(episode, 201); }
      if (url.endsWith("/episodes")) return dataResponse([]);
      return dataResponse(null);
    });
    navigateToSection("Producción");
    fireEvent.click(screen.getByRole("button", { name: "Episodios y escenas" }));
    fireEvent.click(await screen.findByRole("button", { name: /Nuevo episodio/ }));
    fireEvent.change(screen.getByPlaceholderText("EP01"), { target: { value: "EP01" } });
    fireEvent.change(screen.getByLabelText("Título"), { target: { value: "Pilot" } });
    fireEvent.change(screen.getByLabelText("Descripción (opcional)"), { target: { value: "Opening" } });
    fireEvent.change(screen.getByLabelText("Estado"), { target: { value: "ACTIVE" } });
    fireEvent.click(screen.getByRole("button", { name: "Crear" }));
    expect(await screen.findByText("Episodio creado.")).toBeTruthy();
    expect(sent).toMatchObject({ code: "EP01", title: "Pilot", status: "ACTIVE" });
  });

  it("creates a scene under its selected episode", async () => {
    let sent: Record<string, unknown> | undefined;
    const episode = { id: "ep-1", code: "EP01", title: "Pilot", description: null, status: "DRAFT", version: 1 };
    const scene = { id: "sc-1", episodeId: "ep-1", code: "SC01", title: "Opening", description: null, status: "DRAFT", order: 0, version: 1 };
    await openedApp("READ_WRITE", (url, init) => {
      if (url.endsWith("/episodes") && init?.method !== "POST") return dataResponse([episode]);
      if (url.endsWith("/episodes/ep-1/scenes") && init?.method === "POST") { sent = JSON.parse(String(init.body)); return dataResponse(scene, 201); }
      if (url.endsWith("/episodes/ep-1/scenes")) return dataResponse([]);
      return dataResponse(null);
    });
    navigateToSection("Producción");
    fireEvent.click(screen.getByRole("button", { name: "Episodios y escenas" }));
    fireEvent.click(await screen.findByRole("button", { name: /EP01/ }));
    fireEvent.click(await screen.findByRole("button", { name: /Añadir escena/ }));
    fireEvent.change(screen.getByPlaceholderText("SC01"), { target: { value: "SC01" } });
    fireEvent.change(screen.getByLabelText("Título"), { target: { value: "Opening" } });
    fireEvent.click(screen.getByRole("button", { name: "Crear" }));
    expect(sent).toMatchObject({ code: "SC01", order: 0 });
    expect(await screen.findByText("Escena creada.", { selector: ".notice" })).toBeTruthy();
  });

  it("creates a shot under its selected scene", async () => {
    let sent: Record<string, unknown> | undefined;
    const episode = { id: "ep-1", code: "EP01", title: "Pilot", description: null, status: "DRAFT", version: 1 };
    const scene = { id: "sc-1", episodeId: "ep-1", code: "SC01", title: "Opening", description: null, status: "DRAFT", order: 0, version: 1 };
    const shot = { id: "sh-1", sceneId: "sc-1", code: "SH01", description: "Wide shot", status: "DRAFT", order: 0, durationMs: null, version: 1 };
    await openedApp("READ_WRITE", (url, init) => {
      if (url.endsWith("/episodes") && init?.method !== "POST") return dataResponse([episode]);
      if (url.endsWith("/episodes/ep-1/scenes")) return dataResponse([scene]);
      if (url.endsWith("/scenes/sc-1/shots") && init?.method === "POST") { sent = JSON.parse(String(init.body)); return dataResponse(shot, 201); }
      if (url.endsWith("/shots")) return dataResponse([]);
      return dataResponse(null);
    });
    navigateToSection("Producción");
    fireEvent.click(screen.getByRole("button", { name: "Episodios y escenas" }));
    fireEvent.click(await screen.findByRole("button", { name: /EP01/ }));
    fireEvent.click(await screen.findByRole("button", { name: /SC01/ }));
    fireEvent.click(await screen.findByRole("button", { name: /Añadir shot/ }));
    fireEvent.change(screen.getByPlaceholderText("SH01"), { target: { value: "SH01" } });
    fireEvent.change(screen.getByLabelText("Descripción"), { target: { value: "Wide shot" } });
    fireEvent.click(screen.getByRole("button", { name: "Crear" }));
    expect(await screen.findByText("Shot creado.")).toBeTruthy();
    expect(sent).toMatchObject({ code: "SH01", order: 0, description: "Wide shot" });
  });

  it("drops a stale session and returns to Open Project after server restart", async () => {
    setupFetch((url) => url.endsWith("/session-stale") ? errorResponse("SESSION_NOT_FOUND", "Project session not found", undefined, 404) : dataResponse(null));
    sessionStorage.setItem("vertoria-session-id", "session-stale");
    render(<App />);
    expect(await screen.findByRole("button", { name: /Abrir otro proyecto/ })).toBeTruthy();
    expect(sessionStorage.getItem("vertoria-session-id")).toBeNull();
  });

  it("keeps version-conflict errors visible and does not silently overwrite", async () => {
    const episode = { id: "ep-1", code: "EP01", title: "Pilot", description: "Original", status: "DRAFT", version: 1 };
    await openedApp("READ_WRITE", (url, init) => {
      if (url.endsWith("/episodes") && init?.method !== "POST") return dataResponse([episode]);
      if (url.endsWith("/episodes/ep-1") && init?.method === "PATCH") return errorResponse("VERSION_CONFLICT", "Entity version is stale", { expected: "1", actual: "2" });
      return dataResponse(null);
    });
    navigateToSection("Producción");
    fireEvent.click(screen.getByRole("button", { name: "Episodios y escenas" }));
    fireEvent.click(await screen.findByRole("button", { name: /EP01/ }));
    fireEvent.click(screen.getByRole("button", { name: "Editar detalles" }));
    fireEvent.change(screen.getByLabelText("Descripción"), { target: { value: "Attempted overwrite" } });
    fireEvent.click(screen.getByRole("button", { name: "Guardar cambios" }));
    expect(await screen.findByRole("alert")).toBeTruthy();
    expect(screen.getByText(/Conflicto de versión/)).toBeTruthy();
    expect(screen.getByDisplayValue("Attempted overwrite")).toBeTruthy();
  });

  it("shows API loading failures as visible errors", async () => {
    setupFetch(() => Promise.reject(new Error("offline"))); render(<App />);
    expect(await screen.findByRole("alert")).toBeTruthy();
    expect(screen.getByText(/No fue posible conectar/)).toBeTruthy();
  });

  it("humanizes discovery roles, methods, review and one-item counts in READ_ONLY", async () => {
    const sourceId="SRC_12345678123442348234123456789abc";
    const role={candidateId:"DC_11111111111111111111111111111111",sourceId,role:"ADAPTATION",confidence:0.78,method:"SOURCE_METADATA",reasons:["El nombre de la fuente contiene una señal de adaptación."],evidence:[{evidenceType:"SOURCE_METADATA",sourceId,field:"displayName",value:"Guion cinematográfico.docx"}],reviewStatus:"UNREVIEWED"};
    const chapter={candidateId:"DC_22222222222222222222222222222222",sourceId,type:"CHAPTER",labelText:"Capítulo 1",confidence:0.98,method:"EXPLICIT_MARKDOWN_HEADING",reasons:["Encabezado explícito."],evidence:{sourceId,blockId:"NB_12345678123456781234567812345678",locator:{sourceId,normalizedStart:0,normalizedEnd:11},snippet:"## Capítulo 1"},reviewStatus:"UNREVIEWED"};
    const discovery={discoveryVersion:"2",status:"READY",sourceSnapshots:[{sourceId,displayName:"Guion cinematográfico.docx",normalizationStatus:"READY",blockCount:1,characterCount:12}],workCandidates:[{candidateId:"DC_33333333333333333333333333333333",workCandidateId:"WORK_1",sourceIds:[sourceId],confidence:0.55,method:"SINGLE_SOURCE_CANDIDATE",reasons:["Fuente conservada por separado."],evidence:chapter.evidence,reviewStatus:"UNREVIEWED"}],titleCandidates:[],sourceRoleCandidates:[role],structureCandidates:[chapter],ambiguities:[]};
    await openedApp("READ_ONLY",url=>url.endsWith("/discovery")?dataResponse({status:"READY",sourceCount:1,normalizedSourceCount:1,discovery}):dataResponse(null));
    navigateToSection("Descubrimiento");
    expect(await screen.findByText("1 fuente · 1 obra candidata · 1 división")).toBeTruthy();
    fireEvent.click(screen.getByRole("button",{name:/Adaptación.*Rol de la fuente/}));
    expect(await screen.findByRole("heading",{name:"Adaptación"})).toBeTruthy();
    expect(screen.getByText("Metadatos de la fuente")).toBeTruthy();
    expect(screen.getAllByText(/Sin revisar/).length).toBeGreaterThan(0);
    expect(screen.getAllByText("Guion cinematográfico.docx").length).toBeGreaterThan(0);
    expect(screen.queryByRole("button",{name:"Aceptar"})).toBeNull();
    const technical=screen.getByText("Detalles técnicos").closest("details")!;
    expect(within(technical).getByText("SOURCE_METADATA")).toBeTruthy();
    fireEvent.click(screen.getByRole("button",{name:/Capítulo: Capítulo 1/}));
    expect(await screen.findByRole("heading",{name:"Capítulo: Capítulo 1"})).toBeTruthy();
  });

  it("pluralizes two structural divisions in the Discovery summary", async () => {
    const sourceId="SRC_12345678123442348234123456789abc";
    const makeChapter=(id:string,label:string)=>({candidateId:id,sourceId,type:"CHAPTER",labelText:label,confidence:0.82,method:"TEXT_PATTERN",reasons:["Patrón reconocido."],evidence:{sourceId,blockId:`NB_${id.slice(-32)}`,locator:{sourceId,normalizedStart:0,normalizedEnd:label.length},snippet:label},reviewStatus:"UNREVIEWED"});
    const discovery={discoveryVersion:"2",status:"READY",sourceSnapshots:[{sourceId,displayName:"novela.md",normalizationStatus:"READY",blockCount:2,characterCount:20}],workCandidates:[],titleCandidates:[],sourceRoleCandidates:[],structureCandidates:[makeChapter("DC_22222222222222222222222222222222","Capítulo 1"),makeChapter("DC_33333333333333333333333333333333","Capítulo 2")],ambiguities:[]};
    await openedApp("READ_ONLY",url=>url.endsWith("/discovery")?dataResponse({status:"READY",sourceCount:1,normalizedSourceCount:1,discovery}):dataResponse(null));
    navigateToSection("Descubrimiento");
    expect(await screen.findByText("1 fuente · 0 obras candidatas · 2 divisiones")).toBeTruthy();
  });

  it.each([
    ["Aceptar", "ACCEPTED", "Aceptado"],
    ["Rechazar", "REJECTED", "Rechazado"],
    ["Re-analizar", "ANALYSIS", "Discovery actualizado."],
  ] as const)("keeps Discovery selection, list scroll, and focus stable after %s", async (action,decision,expected) => {
    const sourceId="SRC_12345678123442348234123456789abc";
    const first={candidateId:"DC_11111111111111111111111111111111",sourceId,role:"ADAPTATION",confidence:0.78,method:"SOURCE_METADATA",reasons:["Señal en metadata."],evidence:{evidenceType:"SOURCE_METADATA",sourceId,field:"displayName",value:"Guion.docx"},reviewStatus:"UNREVIEWED"};
    const second={candidateId:"DC_22222222222222222222222222222222",sourceId,role:"REFERENCE",confidence:0.72,method:"SOURCE_METADATA",reasons:["Señal en metadata."],evidence:{evidenceType:"SOURCE_METADATA",sourceId,field:"displayName",value:"Referencias.docx"},reviewStatus:"UNREVIEWED"};
    const discovery={discoveryVersion:"2",status:"READY",sourceSnapshots:[{sourceId,displayName:"Guion.docx",normalizationStatus:"READY",blockCount:12,characterCount:200}],workCandidates:[],titleCandidates:[],sourceRoleCandidates:[first,second],structureCandidates:[],ambiguities:[]};
    let current=discovery;
    await openedApp("READ_WRITE",async(url,init)=>{
      if(url.endsWith("/discovery/candidates/"+first.candidateId+"/review")){
        const body=JSON.parse(String(init?.body)) as {decision:"ACCEPTED"|"REJECTED"};
        current={...current,sourceRoleCandidates:current.sourceRoleCandidates.map(candidate=>candidate.candidateId===first.candidateId?{...candidate,reviewStatus:body.decision}:candidate)};
        return dataResponse(null);
      }
      if(url.endsWith("/discovery"))return init?.method==="POST"?dataResponse(null):dataResponse({status:"READY",sourceCount:1,normalizedSourceCount:1,discovery:current});
      return dataResponse(null);
    });
    navigateToSection("Descubrimiento");
    const selected=await screen.findByRole("button",{name:/Adaptación.*Rol de la fuente/});
    fireEvent.click(selected);
    const list=screen.getByText(/CANDIDATOS DE DISCOVERY/).closest(".discovery-list") as HTMLElement;
    list.scrollTop=128;
    const actionButton=screen.getByRole("button",{name:action});
    actionButton.focus();
    const initialUrl=window.location.href;
    fireEvent.click(actionButton);
    if(action==="Re-analizar")expect(await screen.findByText(expected)).toBeTruthy();
    else await waitFor(()=>expect(screen.getByText(new RegExp(`Revisión: ${expected}`))).toBeTruthy());
    expect(screen.getByRole("heading",{name:"Adaptación"})).toBeTruthy();
    const listStatus=decision==="ANALYSIS"?"Sin revisar":expected;
    expect(screen.getByRole("button",{name:new RegExp(`Adaptación.*${listStatus}`)}).className).toContain("active");
    expect(screen.getByText(/CANDIDATOS DE DISCOVERY/).closest(".discovery-list")).toBe(list);
    expect(list.scrollTop).toBe(128);
    expect(document.activeElement).toBe(actionButton);
    expect(screen.queryByText("Guardando…")).toBeNull();
    expect(window.location.href).toBe(initialUrl);
  });
});

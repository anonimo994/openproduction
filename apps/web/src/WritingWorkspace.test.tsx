// @vitest-environment jsdom
import React from "react";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  editorProps: null as null | Record<string, any>,
  flushSave: vi.fn<() => Promise<void>>(),
  listDocuments: vi.fn(),
  getCollection: vi.fn(),
  updateCollection: vi.fn(),
  rememberLastOpened: vi.fn(),
  listVersions: vi.fn(),
  openVersion: vi.fn(),
  openCurrent: vi.fn(),
  restoreVersion: vi.fn(),
  acquireLease: vi.fn(),
  renewLease: vi.fn(),
  releaseLease: vi.fn(),
  createDocument: vi.fn(),
  projectDiscovery: vi.fn(),
  listSources: vi.fn(),
  linkExistingSourceWork: vi.fn(),
  sourcePreview: vi.fn(),
  convertToDocx: vi.fn(),
}));

vi.mock("@casualoffice/docs", async () => {
  const ReactModule = await import("react");
  return {
    convertToDocx: (...args: unknown[]) => mocks.convertToDocx(...args),
    CasualEditor: ReactModule.forwardRef((props: Record<string, any>, ref: React.ForwardedRef<unknown>) => {
      mocks.editorProps = props;
      ReactModule.useImperativeHandle(ref, () => ({ flushSave: () => mocks.flushSave() }));
      ReactModule.useEffect(() => { if (String(props.docId).startsWith("historical:")) void props.fileSource.open(props.docId); }, [props.docId]);
      return ReactModule.createElement("div", { "data-testid": "mock-casual-editor" });
    }),
  };
});

vi.mock("./api.js", () => ({
  ApiError: class ApiError extends Error { code: string; status: number; constructor(message: string, code: string, status = 0) { super(message); this.code = code; this.status = status; } },
  vertoriaApi: {
    listWritingDocuments: (...args: unknown[]) => mocks.listDocuments(...args),
    getWritingCollection: (...args: unknown[]) => mocks.getCollection(...args),
    updateWritingCollection: (...args: unknown[]) => mocks.updateCollection(...args),
    listWritingDocumentVersions: (...args: unknown[]) => mocks.listVersions(...args),
    openWritingDocumentVersion: (...args: unknown[]) => mocks.openVersion(...args),
    openWritingDocument: (...args: unknown[]) => mocks.openCurrent(...args),
    restoreWritingDocumentVersion: (...args: unknown[]) => mocks.restoreVersion(...args),
    createWritingDocument: (...args: unknown[]) => mocks.createDocument(...args),
    projectDiscovery: (...args: unknown[]) => mocks.projectDiscovery(...args),
    listSources: (...args: unknown[]) => mocks.listSources(...args),
    linkExistingSourceWork: (...args: unknown[]) => mocks.linkExistingSourceWork(...args),
    sourcePreview: (...args: unknown[]) => mocks.sourcePreview(...args),
    acquireWritingLease: (...args: unknown[]) => mocks.acquireLease(...args),
    renewWritingLease: (...args: unknown[]) => mocks.renewLease(...args),
    releaseWritingLease: (...args: unknown[]) => mocks.releaseLease(...args),
  },
}));

import { WritingWorkspace } from "./WritingWorkspace.js";
import { createBlankWritingDocx } from "./writing-docx-template.js";

const docs = [
  { id: "doc-a", name: "DOC-A.docx", size: 100, modifiedAt: "2026-10-20T10:00:00.000Z", etag: "a" },
  { id: "doc-b", name: "DOC-B.docx", size: 100, modifiedAt: "2026-10-20T10:00:00.000Z", etag: "b" },
];
const collection = { schemaVersion: 1, revision: 0, works: [], nodes: [] };
let documentState = [...docs];
let collectionState: { schemaVersion: number; revision: number; works: Array<{ id: string; title: string; order: number }>; nodes: any[] } = collection;

beforeEach(() => {
  mocks.editorProps = null;
  mocks.flushSave.mockReset().mockResolvedValue(undefined);
  documentState = [...docs];
  collectionState = collection;
  mocks.listDocuments.mockReset().mockImplementation(async () => documentState);
  mocks.getCollection.mockReset().mockImplementation(async () => collectionState);
  mocks.updateCollection.mockReset().mockImplementation(async (_session: string, expectedRevision: number, payload: any) => {
    collectionState = { schemaVersion: 1, revision: expectedRevision + 1, ...payload };
    return collectionState;
  });
  mocks.createDocument.mockReset();
  mocks.projectDiscovery.mockReset().mockResolvedValue({ status: "READY", discovery: { reviewedWorks: [] } });
  mocks.listSources.mockReset().mockResolvedValue([]);
  mocks.linkExistingSourceWork.mockReset();
  mocks.sourcePreview.mockReset();
  mocks.convertToDocx.mockReset().mockResolvedValue(new Uint8Array([80, 75, 3, 4]));
  mocks.rememberLastOpened.mockReset();
  mocks.listVersions.mockReset().mockResolvedValue({ currentRevision: 2, currentEtag: "etag-current", versions: [
    { revision: 2, revisionId: "rev-2", etag: "etag-current", size: 100, savedAt: "2026-10-20T12:00:00.000Z", reason: "SAVE" },
    { revision: 1, revisionId: "rev-1", etag: "etag-old", size: 90, savedAt: "2026-10-20T11:00:00.000Z", reason: "CREATE" },
  ] });
  mocks.openVersion.mockReset().mockResolvedValue({ bytes: new ArrayBuffer(8), etag: "etag-old" });
  mocks.openCurrent.mockReset().mockResolvedValue({ bytes: new ArrayBuffer(8), etag: "etag-current" });
  mocks.restoreVersion.mockReset().mockResolvedValue({ ...docs[0], etag: "etag-old" });
  mocks.acquireLease.mockReset().mockResolvedValue({ leaseId: "lease", leaseToken: "opaque-lease-token-for-test-123456", fencingToken: 1, expiresAt: Date.now() + 45_000 });
  mocks.renewLease.mockReset().mockResolvedValue({ leaseId: "lease", leaseToken: "opaque-lease-token-for-test-123456", fencingToken: 1, expiresAt: Date.now() + 45_000 });
  mocks.releaseLease.mockReset().mockResolvedValue({ released: true });
  localStorage.clear();
});
afterEach(() => { cleanup(); });

function renderWorkspace(mode: "READ_WRITE" | "READ_ONLY" = "READ_WRITE", onOpenSource = vi.fn()) {
  const session = { id: "session-fixture", stableProjectId: "fixture-project", mode, metadata: { name: "Synthetic fixture", format: "SDS" } } as any;
  const onFlushAvailable = vi.fn();
  render(<WritingWorkspace session={session} mode={mode} onFlushAvailable={onFlushAvailable} onOpenSource={onOpenSource} />);
  return onFlushAvailable;
}

describe("WritingWorkspace save status", () => {
  it("reports pending, saving, durable saved, and ignores callbacks from a different active document", async () => {
    renderWorkspace();
    await screen.findByTestId("mock-casual-editor");
    await screen.findByText("2 documentos en el proyecto");
    const docAProps = mocks.editorProps!;
    act(() => docAProps.onDirtyChange(true));
    expect(screen.getByRole("status").textContent).toBe("Cambios pendientes");
    act(() => docAProps.onAutosaveState({ status: "saving", lastSavedAt: null }));
    expect(screen.getByRole("status").textContent).toBe("Guardando");
    act(() => docAProps.onAutosaveState({ status: "saved", lastSavedAt: new Date() }));
    expect(screen.getByRole("status").textContent).toBe("Guardado");

    fireEvent.click(screen.getByRole("button", { name: /DOC-B/ }));
    await waitFor(() => expect(mocks.editorProps?.docId).toBe("doc-b"));
    act(() => mocks.editorProps!.onDirtyChange(true));
    act(() => docAProps.onAutosaveState({ status: "saved", lastSavedAt: new Date() }));
    expect(screen.getByRole("status").textContent).toBe("Cambios pendientes");
  });

  it("keeps the document dirty and blocks switching when the durable flush fails", async () => {
    renderWorkspace();
    await screen.findByTestId("mock-casual-editor");
    await screen.findByText("2 documentos en el proyecto");
    act(() => mocks.editorProps!.onDirtyChange(true));
    mocks.flushSave.mockRejectedValueOnce(new Error("Synthetic write failure"));
    fireEvent.click(screen.getByRole("button", { name: /DOC-B/ }));
    await waitFor(() => expect(screen.getByRole("alert").textContent).toContain("Synthetic write failure"));
    expect(mocks.editorProps?.docId).toBe("doc-a");
    expect(screen.getByRole("status").textContent).toBe("Error al guardar");
    expect(screen.getByRole("button", { name: /DOC-A/ }).getAttribute("aria-current")).toBe("true");
  });

  it("clears dirty only after a successful flush round-trip", async () => {
    const registered = renderWorkspace();
    await screen.findByTestId("mock-casual-editor");
    await screen.findByText("2 documentos en el proyecto");
    act(() => mocks.editorProps!.onDirtyChange(true));
    await act(async () => { await registered.mock.calls.at(-1)?.[0](); });
    expect(mocks.flushSave).toHaveBeenCalledOnce();
    expect(screen.getByRole("status").textContent).toBe("Guardado");
  });
});

describe("WritingWorkspace presentation", () => {
  it("shares one layout and grouped toolbar between linked chapters and editable DOCX", async () => {
    const chapter = { id: "chapter-node", workId: "editorial-work", parentId: null, kind: "GROUP", title: "Synthetic chapter", order: 0, unitType: "CHAPTER", sourceDocumentId: "source-chapter" };
    collectionState = { schemaVersion: 1, revision: 0, works: [{ id: "editorial-work", title: "Synthetic work", order: 0 }], nodes: [chapter] };
    mocks.listSources.mockResolvedValue([{ sourceId: "source-chapter", displayName: "chapter.md", originalFileName: "chapter.md", format: "MARKDOWN", relativePath: "sources/chapter.md", byteSize: 10, sha256: "synthetic-hash", encoding: "utf-8", importedAt: "2026-10-22T00:00:00.000Z" }]);
    localStorage.setItem("vertoria-writing-selection:fixture-project", JSON.stringify({ kind: "NODE", id: chapter.id }));
    renderWorkspace("READ_ONLY");

    await waitFor(() => expect(document.querySelector(".writing-linked-source-card")).not.toBeNull());
    const linkedLayout = document.querySelector(".writing-layout")!;
    expect([...linkedLayout.children].map((element) => element.className)).toEqual(["writing-collection", "writing-editor-column", "writing-inspector"]);
    expect(screen.getByRole("group", { name: "Acciones de archivo" })).toBeTruthy();
    expect(screen.getByRole("group", { name: "Acciones de organización" })).toBeTruthy();
    expect(document.querySelector(".writing-document-tools")).toBeNull();

    cleanup();
    collectionState = { schemaVersion: 1, revision: 0, works: [{ id: "editorial-work", title: "Synthetic work", order: 0 }], nodes: [{ id: "document-node", workId: "editorial-work", parentId: null, kind: "DOCUMENT", title: "Synthetic DOCX", order: 0, documentId: "doc-a" }] };
    localStorage.setItem("vertoria-writing-selection:fixture-project", JSON.stringify({ kind: "NODE", id: "document-node" }));
    renderWorkspace("READ_ONLY");

    await screen.findByTestId("mock-casual-editor");
    const docxLayout = document.querySelector(".writing-layout")!;
    expect([...docxLayout.children].map((element) => element.className)).toEqual(["writing-collection", "writing-editor-column", "writing-inspector"]);
    expect(screen.getByRole("group", { name: "Acciones de archivo" })).toBeTruthy();
    expect(screen.getByRole("group", { name: "Acciones de organización" })).toBeTruthy();
    expect(screen.getByLabelText("Estado editorial").hasAttribute("disabled")).toBe(true);
  });

  it("shows linked source details for a selected chapter leaf and opens its original in Sources", async () => {
    const chapter = { id: "chapter-node", workId: "editorial-work", parentId: null, kind: "GROUP", title: "CH001 · Capítulo inicial", order: 0, unitType: "CHAPTER", sourceDocumentId: "source-ch001" };
    collectionState = { schemaVersion: 1, revision: 0, works: [{ id: "editorial-work", title: "Obra sintética", order: 0 }], nodes: [chapter] };
    mocks.listSources.mockResolvedValue([{ sourceId: "source-ch001", displayName: "CH001.docx", originalFileName: "chapter.docx", format: "DOCX", relativePath: "sources/chapter.docx", byteSize: 100, sha256: "synthetic-hash", encoding: null, importedAt: "2026-10-22T00:00:00.000Z", provenance: { kind: "LEGACY_CANON_CHAPTER", legacyChapterId: "CH001", legacyStatus: "ACTIVE", legacyCanonStatus: "CONFIRMED", activeCanon: true, recordKind: "chapter", ordinal: 1, canonManifestRelativePath: ".studio/canon.json" } }]);
    localStorage.setItem("vertoria-writing-selection:fixture-project", JSON.stringify({ kind: "NODE", id: chapter.id }));
    const onOpenSource = vi.fn();
    renderWorkspace("READ_ONLY", onOpenSource);
    expect(await screen.findByRole("article", { name: "Capítulo vinculado CH001 · Capítulo inicial" })).toBeTruthy();
    expect(screen.getByText("CH001.docx")).toBeTruthy();
    expect(screen.getByText("Canon activo")).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Expandir CH001/ })).toBeNull();
    const sourceAction = screen.getByRole("button", { name: "Abrir fuente original" });
    const editableAction = screen.getByRole("button", { name: "Crear versión editable" });
    expect(sourceAction.className).toContain("secondary-button");
    expect(sourceAction.className).toContain("writing-linked-source-action");
    expect(editableAction.className).toContain("primary-button");
    expect(editableAction.className).toContain("writing-linked-source-action");
    expect(editableAction.className).not.toContain("compact");
    fireEvent.click(sourceAction);
    expect(onOpenSource).toHaveBeenCalledWith("source-ch001");
    expect(screen.queryByTestId("mock-casual-editor")).toBeNull();
  });

  it("creates one editable copy from complete Markdown and reopens the linked document", async () => {
    const chapter = { id: "chapter-node", workId: "editorial-work", parentId: null, kind: "GROUP", title: "CH001 · Capítulo inicial", order: 0, unitType: "CHAPTER", sourceDocumentId: "source-ch001" };
    const work = { id: "editorial-work", title: "Obra sintética", order: 0 };
    collectionState = { schemaVersion: 1, revision: 0, works: [work], nodes: [chapter] };
    localStorage.setItem("vertoria-writing-selection:fixture-project", JSON.stringify({ kind: "NODE", id: chapter.id }));
    localStorage.setItem("vertoria-writing-expanded:fixture-project", JSON.stringify([work.id]));
    mocks.listSources.mockResolvedValue([{ sourceId: "source-ch001", displayName: "capitulo.md", originalFileName: "capitulo.md", format: "MARKDOWN", relativePath: "sources/capitulo.md", byteSize: 54, sha256: "synthetic-source-hash", encoding: "utf-8", importedAt: "2026-10-22T00:00:00.000Z", normalization: { status: "READY" }, provenance: { kind: "LEGACY_CANON_CHAPTER", legacyChapterId: "CH001", legacyStatus: "ACTIVE", legacyCanonStatus: "CONFIRMED", activeCanon: true, recordKind: "chapter", ordinal: 1, canonManifestRelativePath: ".studio/canon.json" } }]);
    const sourceText = "# Capítulo inicial\n\nTexto íntegro de prueba.\n\nSegundo párrafo.";
    mocks.sourcePreview.mockResolvedValue({ sourceId: "source-ch001", content: sourceText, truncated: false });
    const created = { id: "editable-doc", name: "CH001 - versión editable.docx", size: 4, modifiedAt: "2026-10-22T00:00:00.000Z", etag: "editable-etag" };
    mocks.createDocument.mockImplementation(async (_session: string, _name: string, bytes: ArrayBuffer) => {
      expect(Array.from(new Uint8Array(bytes))).toEqual([80, 75, 3, 4]);
      documentState = [created];
      return created;
    });
    renderWorkspace("READ_WRITE");

    fireEvent.click(await screen.findByRole("button", { name: "Crear versión editable" }));
    await waitFor(() => expect(mocks.updateCollection).toHaveBeenCalledOnce());
    expect(mocks.sourcePreview).toHaveBeenCalledWith("session-fixture", "source-ch001");
    expect(mocks.convertToDocx).toHaveBeenCalledWith(new TextEncoder().encode(sourceText), "md");
    const linkedNode = mocks.updateCollection.mock.calls[0]![2].nodes.find((node: any) => node.documentId === created.id);
    expect(linkedNode).toEqual(expect.objectContaining({ kind: "DOCUMENT", parentId: chapter.id, workId: chapter.workId, documentId: created.id, title: "Versión editable" }));
    await waitFor(() => expect(mocks.editorProps?.docId).toBe(created.id));

    fireEvent.click(screen.getAllByTitle("CH001 · Capítulo inicial")[0]!);
    fireEvent.click(await screen.findByRole("button", { name: "Abrir versión editable" }));
    expect(mocks.createDocument).toHaveBeenCalledOnce();
    expect(mocks.editorProps?.docId).toBe(created.id);
  });

  it("does not create an editable copy in READ_ONLY or from truncated source text", async () => {
    const chapter = { id: "chapter-node", workId: "editorial-work", parentId: null, kind: "GROUP", title: "Capítulo", order: 0, unitType: "CHAPTER", sourceDocumentId: "source-ch001" };
    collectionState = { schemaVersion: 1, revision: 0, works: [{ id: "editorial-work", title: "Obra", order: 0 }], nodes: [chapter] };
    mocks.listSources.mockResolvedValue([{ sourceId: "source-ch001", displayName: "capitulo.md", originalFileName: "capitulo.md", format: "MARKDOWN", relativePath: "sources/capitulo.md", byteSize: 1, sha256: "hash", encoding: "utf-8", importedAt: "2026-10-22T00:00:00.000Z" }]);
    localStorage.setItem("vertoria-writing-selection:fixture-project", JSON.stringify({ kind: "NODE", id: chapter.id }));
    const readOnly = renderWorkspace("READ_ONLY");
    const disabledCreate = await screen.findByRole("button", { name: "Crear versión editable" }) as HTMLButtonElement;
    expect(disabledCreate.disabled).toBe(true);
    expect(mocks.createDocument).not.toHaveBeenCalled();
    cleanup();

    mocks.sourcePreview.mockResolvedValue({ sourceId: "source-ch001", content: "Texto truncado", truncated: true });
    renderWorkspace("READ_WRITE");
    fireEvent.click(await screen.findByRole("button", { name: "Crear versión editable" }));
    expect((await screen.findByRole("alert")).textContent).toContain("no se creó una copia parcial");
    expect(mocks.createDocument).not.toHaveBeenCalled();
    expect(mocks.updateCollection).not.toHaveBeenCalled();
    expect(readOnly).toBeDefined();
  });

  it("keeps the chapter-link form compact, accessible, in flow, and cancellable", async () => {
    const sourceWorkId = "WORKR_0123456789abcdef0123456789abcdef";
    const sourceIds = [...Array.from({ length: 10 }, (_, index) => `source-ch${String(index + 1).padStart(3, "0")}`), "source-ch011"];
    collectionState = { schemaVersion: 1, revision: 0, works: [{ id: "editorial-work", title: "Obra editorial existente", order: 0 }], nodes: [] };
    mocks.projectDiscovery.mockResolvedValue({ status: "READY", discovery: { reviewedWorks: [{ workId: sourceWorkId, title: "Work sintética", reviewStatus: "USER_CONFIRMED", sourceIds }] } });
    mocks.listSources.mockResolvedValue(sourceIds.map((sourceId, index) => ({
      sourceId,
      displayName: `Capítulo ${index + 1}`,
      normalization: { status: "READY" },
      provenance: { kind: "LEGACY_CANON_CHAPTER", legacyChapterId: `CH${String(index + 1).padStart(3, "0")}`, recordKind: index === 10 ? "publication_copy" : "chapter" },
    })));
    renderWorkspace();

    fireEvent.click(await screen.findByRole("button", { name: "Vincular capítulos existentes" }));
    const sourceSelect = await screen.findByLabelText("Work de origen") as HTMLSelectElement;
    const targetSelect = screen.getByLabelText("Obra editorial de destino") as HTMLSelectElement;
    expect(sourceSelect).toBeTruthy();
    expect(targetSelect.disabled).toBe(true);
    fireEvent.change(sourceSelect, { target: { value: sourceWorkId } });
    expect(targetSelect.disabled).toBe(false);
    expect(screen.getByText("10 capítulos disponibles. 1 documento excluido.")).toBeTruthy();

    const disclosure = screen.getByText("Consultar detalles de exclusión");
    expect(disclosure.closest("details")?.open).toBe(false);
    fireEvent.click(disclosure);
    const excludedItem = disclosure.closest("details")?.querySelector("li");
    expect(excludedItem?.textContent).toContain("CH011");
    expect(excludedItem?.textContent).toContain("publication_copy");
    expect(screen.getByRole("button", { name: "Vincular capítulos" })).toBeTruthy();
    const form = screen.getByRole("heading", { name: "Vincular capítulos existentes" }).closest("form");
    const layout = document.querySelector(".writing-layout");
    expect(form && layout && Boolean(form.compareDocumentPosition(layout) & Node.DOCUMENT_POSITION_FOLLOWING)).toBe(true);

    fireEvent.click(screen.getByRole("button", { name: "Cancelar" }));
    expect(screen.queryByRole("heading", { name: "Vincular capítulos existentes" })).toBeNull();
    expect(mocks.linkExistingSourceWork).not.toHaveBeenCalled();
  });

  it("creates the first work from the empty collection using the existing persistence flow", async () => {
    collectionState = { schemaVersion: 1, revision: 0, works: [], nodes: [] };
    renderWorkspace("READ_WRITE");

    fireEvent.click(await screen.findByRole("button", { name: "Crear primera obra" }));
    fireEvent.change(screen.getByRole("textbox", { name: "Nombre de la obra" }), { target: { value: "Obra sintética de prueba" } });
    fireEvent.click(screen.getByRole("button", { name: "Crear obra" }));

    await waitFor(() => expect(mocks.updateCollection).toHaveBeenCalledOnce());
    expect(mocks.updateCollection).toHaveBeenCalledWith("session-fixture", 0, expect.objectContaining({
      works: [expect.objectContaining({ title: "Obra sintética de prueba", order: 0 })],
      nodes: [],
    }));
    expect(await screen.findByText("Obra sintética de prueba")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Crear primera obra" })).toBeNull();
  });

  it("imports a DOCX into the selected editorial hierarchy and exports the saved bytes", async () => {
    const syntheticBytes = new Uint8Array(createBlankWritingDocx());
    const imported = { id: "doc-imported", name: "Imported chapter.docx", size: syntheticBytes.byteLength, modifiedAt: "2026-10-21T10:00:00.000Z", etag: "imported-etag" };
    const work = { id: "work-a", title: "Synthetic work", order: 0 };
    collectionState = { schemaVersion: 1, revision: 0, works: [work], nodes: [] };
    localStorage.setItem("vertoria-writing-selection:fixture-project", JSON.stringify({ kind: "WORK", id: work.id }));
    localStorage.setItem("vertoria-writing-expanded:fixture-project", JSON.stringify([work.id]));
    mocks.createDocument.mockImplementation(async (_session: string, name: string, bytes: ArrayBuffer) => {
      expect(name).toBe("Imported chapter.docx");
      expect(Array.from(new Uint8Array(bytes))).toEqual(Array.from(syntheticBytes));
      documentState = [...documentState, imported];
      return imported;
    });
    mocks.openCurrent.mockResolvedValue({ bytes: syntheticBytes.slice().buffer, etag: imported.etag });

    const originalCreateObjectURL = Object.getOwnPropertyDescriptor(URL, "createObjectURL");
    let exportedBlob: Blob | null = null;
    let downloadedName = "";
    Object.defineProperty(URL, "createObjectURL", { configurable: true, value: vi.fn((blob: Blob) => { exportedBlob = blob; return "blob:synthetic-docx"; }) });
    const clickSpy = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (this: HTMLAnchorElement) { downloadedName = this.download; });
    try {
      renderWorkspace();
      await screen.findByText("Synthetic work");
      const file = new File([syntheticBytes], imported.name, { type: "application/vnd.openxmlformats-officedocument.wordprocessingml.document" });
      Object.defineProperty(file, "arrayBuffer", { configurable: true, value: async () => syntheticBytes.slice().buffer });
      fireEvent.change(screen.getByLabelText("Importar DOCX"), { target: { files: [file] } });

      const importedTreeItem = await screen.findByRole("button", { name: /Imported chapter/ });
      expect(importedTreeItem.textContent).toContain("Documento");
      expect(mocks.updateCollection).toHaveBeenCalledWith("session-fixture", 0, expect.objectContaining({ nodes: [expect.objectContaining({ documentId: imported.id, workId: work.id })] }));
      expect(mocks.editorProps?.features).toEqual({ titleBar: false, panelRail: false });
      expect(screen.queryByText(/El borrador recuperable del SDK es global/)).toBeNull();

      let opened: { bytes: ArrayBuffer; name: string; etag?: string } | undefined;
      await act(async () => { opened = await mocks.editorProps!.fileSource.open(imported.id); });
      expect(opened).toBeDefined();
      expect(Array.from(new Uint8Array(opened!.bytes))).toEqual(Array.from(syntheticBytes));

      act(() => mocks.editorProps!.onDirtyChange(true));
      mocks.openCurrent.mockClear();
      fireEvent.click(screen.getByRole("button", { name: "Exportar DOCX" }));
      await waitFor(() => expect(downloadedName).toBe(imported.name));
      expect(mocks.flushSave).toHaveBeenCalledTimes(1);
      expect(mocks.openCurrent).toHaveBeenCalledWith("session-fixture", imported.id);
      expect(exportedBlob).not.toBeNull();
      expect(Array.from(new Uint8Array(await exportedBlob!.arrayBuffer()))).toEqual(Array.from(syntheticBytes));
      expect(clickSpy).toHaveBeenCalledTimes(1);
    } finally {
      clickSpy.mockRestore();
      if (originalCreateObjectURL) Object.defineProperty(URL, "createObjectURL", originalCreateObjectURL);
      else Reflect.deleteProperty(URL, "createObjectURL");
    }
  });

  it("classifies an existing editorial document and persists the selected unit type", async () => {
    const work = { id: "unit-work", title: "Novela", order: 0 };
    mocks.getCollection.mockResolvedValue({
      schemaVersion: 1, revision: 2, works: [work],
      nodes: [{ id: "unit-node", workId: work.id, parentId: null, kind: "DOCUMENT", title: "DOC-A", order: 0, documentId: "doc-a" }],
    });
    const session = { id: "session-fixture", stableProjectId: "fixture-project", mode: "READ_WRITE", metadata: { name: "Synthetic fixture", format: "SDS" } } as any;
    render(<WritingWorkspace session={session} mode="READ_WRITE" onFlushAvailable={vi.fn()} />);
    const unitType = await screen.findByRole("combobox", { name: "Tipo editorial" }) as HTMLSelectElement;
    expect(unitType.value).toBe("DOCUMENT");
    fireEvent.change(unitType, { target: { value: "SCENE" } });
    await waitFor(() => expect(mocks.updateCollection).toHaveBeenCalledOnce());
    expect(mocks.updateCollection.mock.calls[0]?.[2].nodes[0]).toMatchObject({ id: "unit-node", documentId: "doc-a", unitType: "SCENE" });
    await waitFor(() => expect((screen.getByRole("combobox", { name: "Tipo editorial" }) as HTMLSelectElement).value).toBe("SCENE"));
    expect(screen.getByRole("button", { name: /DOC-A/ }).textContent).toContain("Escena");
  });

  it("saves and reads a document editorial status, defaults old collections to pending, and disables changes in READ_ONLY", async () => {
    const work = { id: "status-work", title: "Novela", order: 0 };
    mocks.getCollection.mockResolvedValue({
      schemaVersion: 1, revision: 3, works: [work],
      nodes: [{ id: "status-node", workId: work.id, parentId: null, kind: "DOCUMENT", title: "DOC-A", order: 0, documentId: "doc-a" }],
    });
    const session = { id: "session-fixture", stableProjectId: "fixture-project", mode: "READ_WRITE", metadata: { name: "Synthetic fixture", format: "SDS" } } as any;
    const onFlushAvailable = vi.fn();
    const { rerender } = render(<WritingWorkspace session={session} mode="READ_WRITE" onFlushAvailable={onFlushAvailable} />);
    const status = await screen.findByRole("combobox", { name: "Estado editorial" }) as HTMLSelectElement;
    expect(status.value).toBe("PENDING");
    fireEvent.change(status, { target: { value: "IN_REVIEW" } });
    await waitFor(() => expect(mocks.updateCollection).toHaveBeenCalledOnce());
    expect(mocks.updateCollection.mock.calls[0]?.slice(0, 2)).toEqual(["session-fixture", 3]);
    expect(mocks.updateCollection.mock.calls[0]?.[2].documentStatuses).toEqual({ "doc-a": "IN_REVIEW" });
    await waitFor(() => expect((screen.getByRole("combobox", { name: "Estado editorial" }) as HTMLSelectElement).value).toBe("IN_REVIEW"));

    rerender(<WritingWorkspace session={{ ...session, mode: "READ_ONLY" }} mode="READ_ONLY" onFlushAvailable={onFlushAvailable} />);
    await waitFor(() => expect((screen.getByRole("combobox", { name: "Estado editorial" }) as HTMLSelectElement).disabled).toBe(true));
    expect((screen.getByRole("combobox", { name: "Estado editorial" }) as HTMLSelectElement).value).toBe("IN_REVIEW");
  });

  it("saves editorial notes on the selected work and keeps them read-only when the project is READ_ONLY", async () => {
    mocks.getCollection.mockResolvedValue({ schemaVersion: 1, revision: 4, works: [{ id: "notes-work", title: "Novela", order: 0 }], nodes: [] });
    const session = { id: "session-fixture", stableProjectId: "fixture-project", mode: "READ_WRITE", metadata: { name: "Synthetic fixture", format: "SDS" } } as any;
    const onFlushAvailable = vi.fn();
    const { rerender } = render(<WritingWorkspace session={session} mode="READ_WRITE" onFlushAvailable={onFlushAvailable} />);
    await screen.findByText("Novela");
    fireEvent.click(document.querySelector('.writing-tree-select[title="Novela"]')!);
    const notes = await screen.findByRole("textbox", { name: "Sinopsis y notas editoriales" });
    fireEvent.change(notes, { target: { value: "La protagonista descubre una carta." } });
    fireEvent.click(screen.getByRole("button", { name: "Guardar notas" }));
    await waitFor(() => expect(mocks.updateCollection).toHaveBeenCalledOnce());
    expect(mocks.updateCollection.mock.calls[0]?.slice(0, 2)).toEqual(["session-fixture", 4]);
    expect(mocks.updateCollection.mock.calls[0]?.[2].works[0]).toMatchObject({ id: "notes-work", title: "Novela", notes: "La protagonista descubre una carta." });
    expect(await screen.findByText("Notas editoriales guardadas.")).toBeTruthy();

    rerender(<WritingWorkspace session={{ ...session, mode: "READ_ONLY" }} mode="READ_ONLY" onFlushAvailable={onFlushAvailable} />);
    await waitFor(() => expect((screen.getByRole("textbox", { name: "Sinopsis y notas editoriales" }) as HTMLTextAreaElement).disabled).toBe(true));
    expect((screen.getByRole("button", { name: "Guardar notas" }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("collapses the editorial tree and enters/exits focus without replacing the editor", async () => {
    mocks.getCollection.mockResolvedValue({
      schemaVersion: 1, revision: 0,
      works: [{ id: "focus-work", title: "Obra de prueba", order: 0 }],
      nodes: [{ id: "focus-node", workId: "focus-work", parentId: null, kind: "DOCUMENT", title: "DOC-A", order: 0, documentId: "doc-a" }],
    });
    renderWorkspace("READ_ONLY");
    const editor = await screen.findByTestId("mock-casual-editor");
    await screen.findByText("2 documentos en el proyecto");
    expect(screen.getByRole("button", { name: /DOC-A/ }).getAttribute("aria-current")).toBe("true");
    expect((screen.getByRole("combobox", { name: "Modo" }) as HTMLSelectElement).disabled).toBe(true);
    expect(mocks.editorProps?.documentMode).toBe("viewing");
    expect(mocks.editorProps?.autosave).toBe(false);
    expect(screen.getByRole("status").textContent).toBe("2 documentos en el proyecto");
    const inspector = screen.getByRole("complementary", { name: "Inspector contextual" });
    expect(inspector.querySelector(".writing-editorial-notes")).toBeTruthy();
    expect(inspector.querySelector("select[aria-label='Estado editorial']")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Historial de versiones" })).toBeTruthy();
    fireEvent.click(screen.getByText("Inspector", { selector: "summary" }));
    expect(inspector.querySelector("details")?.hasAttribute("open")).toBe(false);
    fireEvent.click(screen.getByText("Inspector", { selector: "summary" }));
    expect(inspector.querySelector("details")?.hasAttribute("open")).toBe(true);
    fireEvent.click(screen.getByText("Acciones de colección", { selector: "summary" }));
    expect(screen.getByText("Importar DOCX")).toBeTruthy();
    expect(screen.getByText("Vincular capítulos existentes")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Ocultar colección" }));
    expect(screen.getByRole("button", { name: "Mostrar colección" }).getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(screen.getByRole("button", { name: "Modo concentración" }));
    expect(screen.getByRole("button", { name: "Salir de concentración" }).getAttribute("aria-pressed")).toBe("true");
    expect(document.querySelector(".writing-focus-mode-indicator")?.textContent).toBe("READ ONLY");
    expect(screen.getByRole("status").textContent).toBe("2 documentos en el proyecto");
    fireEvent.click(screen.getByRole("button", { name: "Historial de versiones" }));
    await screen.findByRole("complementary", { name: "Historial de versiones de DOC-A.docx" });
    expect(screen.getByTestId("mock-casual-editor")).toBe(editor);
    fireEvent.keyDown(window, { key: "Escape" });
    expect(screen.getByRole("button", { name: "Historial de versiones" })).toBeTruthy();
    expect(screen.getByTestId("mock-casual-editor")).toBe(editor);
    expect(mocks.editorProps?.docId).toBe("doc-a");

    fireEvent.click(screen.getByRole("button", { name: "Salir de concentración" }));
    expect(screen.getByRole("button", { name: "Mostrar colección" })).toBeTruthy();
    expect(screen.getByTestId("mock-casual-editor")).toBe(editor);
    expect(mocks.editorProps?.docId).toBe("doc-a");
    expect(screen.getByRole("button", { name: /DOC-A/ }).getAttribute("aria-current")).toBe("true");
  });
});

describe("WritingWorkspace editorial sequence", () => {
  const editorialCollection = {
    schemaVersion: 1, revision: 2,
    works: [{ id: "work-1", title: "Obra sintética", order: 0 }, { id: "work-2", title: "Otra obra", order: 1 }],
    nodes: [
      { id: "part-1", workId: "work-1", parentId: null, kind: "GROUP", title: "Parte I", order: 0 },
      { id: "doc-a", workId: "work-1", parentId: "part-1", kind: "DOCUMENT", title: "Capítulo repetido", order: 0, documentId: "doc-a" },
      { id: "nested", workId: "work-1", parentId: "part-1", kind: "GROUP", title: "Subparte", order: 1 },
      { id: "doc-b", workId: "work-1", parentId: "nested", kind: "DOCUMENT", title: "Capítulo repetido", order: 0, documentId: "doc-b" },
      { id: "doc-other", workId: "work-2", parentId: null, kind: "DOCUMENT", title: "Otro", order: 0, documentId: "doc-c" },
    ],
  };

  it("shows real work path and position, navigates across nested groups, and flushes before switching", async () => {
    mocks.listDocuments.mockResolvedValue([...docs, { id: "doc-c", name: "DOC-C.docx", size: 100, modifiedAt: "2026-10-20T10:00:00.000Z", etag: "c" }]);
    mocks.getCollection.mockResolvedValue(editorialCollection);
    localStorage.setItem("vertoria-writing-last-opened:fixture-project", "doc-a");
    renderWorkspace();
    await screen.findByTestId("mock-casual-editor");
    expect(screen.getByLabelText("Ubicación editorial").textContent).toBe("Obra sintética/Parte I/Capítulo repetido");
    expect(screen.getByText("Documento 1 de 2")).toBeTruthy();
    act(() => mocks.editorProps!.onDirtyChange(true));
    fireEvent.click(screen.getByRole("button", { name: "Documento siguiente" }));
    await waitFor(() => expect(mocks.editorProps?.docId).toBe("doc-b"));
    expect(mocks.flushSave).toHaveBeenCalledOnce();
    expect(screen.getByText("Documento 2 de 2")).toBeTruthy();
    expect((screen.getByRole("button", { name: "Documento siguiente" }) as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByRole("button", { name: "Documento anterior" }) as HTMLButtonElement).disabled).toBe(false);
  });

  it("keeps same-work navigation available in READ_ONLY without enabling writes", async () => {
    mocks.listDocuments.mockResolvedValue([...docs, { id: "doc-c", name: "DOC-C.docx", size: 100, modifiedAt: "2026-10-20T10:00:00.000Z", etag: "c" }]);
    mocks.getCollection.mockResolvedValue(editorialCollection);
    localStorage.setItem("vertoria-writing-last-opened:fixture-project", "doc-a");
    renderWorkspace("READ_ONLY");
    await screen.findByTestId("mock-casual-editor");
    expect((screen.getByRole("button", { name: "Documento siguiente" }) as HTMLButtonElement).disabled).toBe(false);
    fireEvent.click(screen.getByText("Acciones de selección"));
    expect((screen.getByRole("button", { name: "+ Documento" }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Documento siguiente" }));
    await waitFor(() => expect(mocks.editorProps?.docId).toBe("doc-b"));
    expect(mocks.flushSave).not.toHaveBeenCalled();
  });

  it("restores an accessible nested selection and valid expansion after remount", async () => {
    mocks.listDocuments.mockResolvedValue([...docs, { id: "doc-c", name: "DOC-C.docx", size: 100, modifiedAt: "2026-10-20T10:00:00.000Z", etag: "c" }]);
    mocks.getCollection.mockResolvedValue(editorialCollection);
    localStorage.setItem("vertoria-writing-last-opened:fixture-project", "doc-b");
    localStorage.setItem("vertoria-writing-selection:fixture-project", JSON.stringify({ kind: "WORK", id: "work-1" }));
    localStorage.setItem("vertoria-writing-expanded:fixture-project", JSON.stringify(["stale-group-id"]));
    const session = { id: "session-fixture", stableProjectId: "fixture-project", mode: "READ_WRITE", metadata: { name: "Synthetic fixture", format: "SDS" } } as any;
    const onFlushAvailable = vi.fn();
    const first = render(<WritingWorkspace session={session} mode="READ_WRITE" onFlushAvailable={onFlushAvailable} />);
    await screen.findByText("3 documentos en el proyecto");
    expect((await screen.findAllByRole("button", { name: /Capítulo repetido/ })).length).toBe(2);
    expect(document.querySelector('.writing-tree-select[title="Obra sintética"]')?.getAttribute("aria-current")).toBe("true");
    expect(screen.getByRole("button", { name: "Contraer Parte I" }).getAttribute("aria-expanded")).toBe("true");
    first.unmount();

    mocks.editorProps = null;
    render(<WritingWorkspace session={session} mode="READ_WRITE" onFlushAvailable={onFlushAvailable} />);
    await screen.findByText("3 documentos en el proyecto");
    await screen.findByTestId("mock-casual-editor");
    expect((mocks.editorProps as Record<string, any> | null)?.docId).toBe("doc-b");
    expect(document.querySelector('.writing-tree-select[title="Obra sintética"]')?.getAttribute("aria-current")).toBe("true");
    expect(screen.getByRole("button", { name: "Contraer Subparte" }).getAttribute("aria-expanded")).toBe("true");
    expect(JSON.parse(localStorage.getItem("vertoria-writing-expanded:fixture-project") ?? "[]")).not.toContain("stale-group-id");
  });
});

describe("WritingWorkspace version history", () => {
  it("opens a selectable lateral history without unmounting Casual Docs and closes with Escape", async () => {
    renderWorkspace("READ_WRITE");
    const editor = await screen.findByTestId("mock-casual-editor");
    act(() => mocks.editorProps!.onDirtyChange(true));
    expect(screen.getByRole("status").textContent).toBe("Cambios pendientes");
    const trigger = screen.getByRole("button", { name: "Historial de versiones" });
    fireEvent.click(trigger);
    await screen.findByRole("button", { name: /Versión 1/ });
    expect(screen.getByRole("complementary", { name: "Historial de versiones de DOC-A.docx" })).toBeTruthy();
    expect(screen.getByText(/ID rev-2/)).toBeTruthy();
    expect(screen.getByRole("button", { name: /Versión 2/ }).textContent).toContain("Guardado");
    expect(screen.getByRole("status").textContent).toBe("Cambios pendientes");
    fireEvent.click(screen.getByRole("button", { name: /Versión 1/ }));
    expect(screen.getByRole("button", { name: /Versión 1/ }).getAttribute("aria-pressed")).toBe("true");
    expect(screen.getByTestId("mock-casual-editor")).toBe(editor);
    fireEvent.keyDown(window, { key: "Escape" });
    expect(screen.queryByRole("complementary", { name: "Historial de versiones de DOC-A.docx" })).toBeNull();
    expect(document.activeElement).toBe(trigger);
    expect(screen.getByTestId("mock-casual-editor")).toBe(editor);
  });

  it("shows empty and failed history states from the actual response", async () => {
    mocks.listVersions.mockResolvedValueOnce({ currentRevision: 0, currentEtag: "", versions: [] });
    renderWorkspace("READ_ONLY");
    await screen.findByTestId("mock-casual-editor");
    fireEvent.click(screen.getByRole("button", { name: "Historial de versiones" }));
    expect(await screen.findByText("No hay revisiones disponibles.")).toBeTruthy();

    cleanup();
    mocks.listVersions.mockRejectedValueOnce(new Error("Synthetic history error"));
    renderWorkspace("READ_ONLY");
    await screen.findByTestId("mock-casual-editor");
    fireEvent.click(screen.getByRole("button", { name: "Historial de versiones" }));
    expect((await screen.findByRole("alert")).textContent).toContain("Synthetic history error");
  });

  it("lists revisions and previews them through an isolated read-only editor", async () => {
    renderWorkspace("READ_ONLY");
    await screen.findByTestId("mock-casual-editor");
    fireEvent.click(screen.getByRole("button", { name: "Historial de versiones" }));
    await screen.findByRole("button", { name: /Versión 1/ });
    expect(screen.getByText("Vigente")).toBeTruthy();
    fireEvent.click(screen.getAllByRole("button", { name: "Previsualizar" })[1]!);
    await screen.findByRole("dialog", { name: /Previsualización · Versión 1/ });
    await waitFor(() => expect(mocks.editorProps?.docId).toBe("historical:doc-a:1"));
    expect(mocks.editorProps?.documentMode).toBe("viewing");
    expect(mocks.editorProps?.autosave).toBe(false);
    expect(mocks.openVersion).toHaveBeenCalledWith("session-fixture", "doc-a", 1);
    expect(mocks.openCurrent).not.toHaveBeenCalled();
  });

  it("flushes pending work, confirms restoration, and sends the current ETag", async () => {
    renderWorkspace();
    await screen.findByTestId("mock-casual-editor");
    fireEvent.click(screen.getByRole("button", { name: "Historial de versiones" }));
    await screen.findByRole("button", { name: /Versión 1/ });
    act(() => mocks.editorProps!.onDirtyChange(true));
    fireEvent.click(screen.getByRole("button", { name: "Recuperar" }));
    expect(screen.getByRole("dialog", { name: "Recuperar versión 1" })).toBeTruthy();
    expect(mocks.restoreVersion).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Confirmar recuperación" }));
    await waitFor(() => expect(mocks.restoreVersion).toHaveBeenCalled());
    expect(mocks.restoreVersion.mock.calls[0]?.slice(0, 4)).toEqual(["session-fixture", "doc-a", 1, "etag-current"]);
    expect(mocks.flushSave).toHaveBeenCalledOnce();
    expect(screen.queryByRole("dialog", { name: "Recuperar versión 1" })).toBeNull();
  });

  it("blocks READ_ONLY recovery while retaining history and preview access", async () => {
    renderWorkspace("READ_ONLY");
    await screen.findByTestId("mock-casual-editor");
    fireEvent.click(screen.getByRole("button", { name: "Historial de versiones" }));
    await screen.findByRole("button", { name: /Versión 1/ });
    expect(screen.getByRole("button", { name: "Recuperar" }).hasAttribute("disabled")).toBe(true);
    expect(screen.getAllByRole("button", { name: "Previsualizar" })).toHaveLength(2);
    expect(mocks.restoreVersion).not.toHaveBeenCalled();
  });

  it("cancels a restoration without writing or closing the history", async () => {
    renderWorkspace("READ_WRITE");
    await screen.findByTestId("mock-casual-editor");
    fireEvent.click(screen.getByRole("button", { name: "Historial de versiones" }));
    await screen.findByRole("button", { name: /Versión 1/ });
    fireEvent.click(screen.getByRole("button", { name: "Recuperar" }));
    fireEvent.click(screen.getByRole("button", { name: "Cancelar" }));
    expect(mocks.restoreVersion).not.toHaveBeenCalled();
    expect(screen.getByRole("complementary", { name: "Historial de versiones de DOC-A.docx" })).toBeTruthy();
  });
});

import { Fragment, useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { CasualEditor, type CasualEditorRef, type FileEntry, type FileSource } from "@casualoffice/docs";
import { convertToDocx, type ForeignFormat } from "@casualoffice/docs";
import type { EditorialDocumentStatus, EditorialNode, EditorialUnitType, EditorialWork, Mode, ProjectDiscovery, ProjectSession, SourceDocument, WritingCollection, WritingDocument, WritingDocumentVersion, WritingDocumentVersionList } from "./api.js";
import { ApiError, vertoriaApi } from "./api.js";
import { casualDocsEsMx } from "./casual-docs.es-MX.js";
import { createBlankWritingDocx } from "./writing-docx-template.js";
import { downloadLocalRecoveryBackup, readLocalRecoveryBackup } from "./local-recovery-backup.js";
import { getDocumentAncestors, getDocumentEditorialPath, getWorkDocumentOrder } from "./writing-navigation.js";

const api = vertoriaApi;
const maxImportedDocxBytes = 15 * 1024 * 1024;
const emptyCollection = (): WritingCollection => ({ schemaVersion: 1, revision: 0, works: [], nodes: [] });
const editorialDocumentStatuses: { value: EditorialDocumentStatus; label: string }[] = [
  { value: "PENDING", label: "Pendiente" },
  { value: "IN_PROGRESS", label: "En desarrollo" },
  { value: "IN_REVIEW", label: "En revisión" },
  { value: "COMPLETED", label: "Finalizado" },
];
const editorialUnitTypes: { value: EditorialUnitType; label: string; kind: EditorialNode["kind"] }[] = [
  { value: "FOLDER", label: "Carpeta", kind: "GROUP" },
  { value: "VOLUME", label: "Volumen", kind: "GROUP" },
  { value: "PART", label: "Parte", kind: "GROUP" },
  { value: "CHAPTER", label: "Capítulo", kind: "GROUP" },
  { value: "SCENE", label: "Escena", kind: "GROUP" },
  { value: "CHAPTER", label: "Capítulo", kind: "DOCUMENT" },
  { value: "SCENE", label: "Escena", kind: "DOCUMENT" },
  { value: "FRAGMENT", label: "Fragmento", kind: "DOCUMENT" },
  { value: "DOCUMENT", label: "Documento", kind: "DOCUMENT" },
];
function editorialUnitTypeFor(node: EditorialNode): EditorialUnitType { return node.unitType ?? (node.kind === "GROUP" ? "FOLDER" : "DOCUMENT"); }
function editorialUnitTypeLabel(node: EditorialNode): string { return editorialUnitTypes.find((option) => option.kind === node.kind && option.value === editorialUnitTypeFor(node))?.label ?? "Documento"; }
function linkedChapterStatusLabel(source: SourceDocument): string {
  if (source.provenance?.kind !== "LEGACY_CANON_CHAPTER") return "Fuente narrativa vinculada";
  if (source.provenance.activeCanon) return "Canon activo";
  const status = source.provenance.legacyStatus === "WORKING_DRAFT" ? "Borrador de trabajo" : source.provenance.legacyStatus.replaceAll("_", " ");
  const review = source.provenance.legacyCanonStatus === "REVIEW_REQUIRED" ? "Revisión requerida" : source.provenance.legacyCanonStatus.replaceAll("_", " ");
  return `${status} · ${review}`;
}

class VertoriaWritingFileSource implements FileSource {
  readonly kind = "personal" as const;
  readonly label = "Vertoria Studio";
  private readonly etags = new Map<string, string>();
  private readonly leases = new Map<string, { leaseToken: string; expiresAt: number }>();
  private readonly pendingLeases = new Map<string, Promise<string>>();
  private readonly recentKey: string;
  constructor(private readonly sessionId: string, stableProjectId: string, readonly clientId: string) { this.recentKey = `vertoria-writing-last-opened:${stableProjectId}`; }
  async list(): Promise<FileEntry[]> { return (await api.listWritingDocuments(this.sessionId)).map((document) => this.entry(document)); }
  async open(id: string): Promise<{ bytes: ArrayBuffer; name: string; etag?: string }> {
    await this.ensureLease(id);
    const opened = await api.openWritingDocument(this.sessionId, id); this.etags.set(id, opened.etag);
    return { bytes: opened.bytes, name: (await this.findName(id)), etag: opened.etag };
  }
  async save(id: string | null, bytes: ArrayBuffer, opts?: { etag?: string; name?: string }): Promise<{ id: string; etag: string }> {
    const etag = id ? opts?.etag ?? this.etags.get(id) : undefined;
    if (id && !etag) throw new ApiError("No se pudo confirmar la revisión actual antes de guardar.", "DOCUMENT_PRECONDITION_REQUIRED", 428);
    const leaseToken = id ? await this.ensureLease(id) : "";
    const saved = id ? await api.saveWritingDocument(this.sessionId, id, bytes, etag!, this.clientId, leaseToken) : await api.createWritingDocument(this.sessionId, opts?.name ?? "Documento.docx", bytes);
    this.etags.set(saved.id, saved.etag); return { id: saved.id, etag: saved.etag };
  }
  async rename(id: string, newName: string): Promise<void> {
    const etag = this.etags.get(id); if (!etag) throw new ApiError("No se pudo confirmar la revisión actual antes de renombrar.", "DOCUMENT_PRECONDITION_REQUIRED", 428);
    await api.renameWritingDocument(this.sessionId, id, newName, etag, this.clientId, await this.ensureLease(id));
  }
  async ensureLease(id: string): Promise<string> {
    const current = this.leases.get(id); if (current && current.expiresAt > Date.now() + 15_000) return current.leaseToken;
    const pending = this.pendingLeases.get(id); if (pending) return pending;
    const tokenPromise = (async () => {
      const lease = current
        ? await api.renewWritingLease(this.sessionId, id, this.clientId, current.leaseToken)
        : await api.acquireWritingLease(this.sessionId, id, this.clientId);
      this.leases.set(id, { leaseToken: lease.leaseToken, expiresAt: lease.expiresAt }); return lease.leaseToken;
    })();
    this.pendingLeases.set(id, tokenPromise);
    try { return await tokenPromise; } finally { this.pendingLeases.delete(id); }
  }
  async renewLease(id: string): Promise<void> { const lease = this.leases.get(id); if (lease) await this.ensureLease(id); }
  async releaseLease(id: string): Promise<void> {
    const lease = this.leases.get(id); this.leases.delete(id);
    if (lease) await api.releaseWritingLease(this.sessionId, id, this.clientId, lease.leaseToken).catch(() => undefined);
  }
  async delete(): Promise<void> { throw new ApiError("El archivo permanece en el proyecto; archivar no está disponible desde el editor.", "DOCUMENT_ARCHIVE_REQUIRED", 409); }
  watchRecent(): () => void { return () => undefined; }
  async rememberLastOpened(id: string | null): Promise<void> { if (id) localStorage.setItem(this.recentKey, id); else localStorage.removeItem(this.recentKey); }
  async lastOpened(): Promise<string | null> { return localStorage.getItem(this.recentKey); }
  private async findName(id: string): Promise<string> {
    const entry = (await this.list()).find((item) => item.id === id);
    if (!entry) throw new ApiError("El documento ya no existe en el proyecto.", "DOCUMENT_NOT_FOUND", 404);
    return entry.name;
  }
  private entry(document: WritingDocument): FileEntry { this.etags.set(document.id, document.etag); return { id: document.id, name: document.name, size: document.size, modifiedAt: document.modifiedAt, source: "personal" }; }
}

type Selection = { kind: "WORK" | "NODE" | "ORPHAN"; id: string } | null;
type DraftCommand = "CREATE_WORK" | "CREATE_GROUP" | "CREATE_DOCUMENT" | "RENAME" | null;
type SavePhase = "idle" | "pending" | "saving" | "saved" | "error";

function readExpandedState(projectId: string): Set<string> {
  try {
    const value = JSON.parse(localStorage.getItem(`vertoria-writing-expanded:${projectId}`) ?? "[]");
    return new Set(Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : []);
  } catch { return new Set(); }
}

function readTreeSelection(projectId: string): Selection {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(`vertoria-writing-selection:${projectId}`) ?? "null");
    if (!value || typeof value !== "object") return null;
    const candidate = value as { kind?: unknown; id?: unknown };
    return ["WORK", "NODE", "ORPHAN"].includes(String(candidate.kind)) && typeof candidate.id === "string"
      ? { kind: candidate.kind as "WORK" | "NODE" | "ORPHAN", id: candidate.id }
      : null;
  } catch { return null; }
}

export function WritingWorkspace({ session, mode, onFlushAvailable, onOpenSource }: { session: ProjectSession; mode: Mode; onFlushAvailable: (flush: () => Promise<boolean>) => void; onOpenSource?: (sourceId: string) => void }) {
  const [documents, setDocuments] = useState<WritingDocument[]>([]);
  const [collection, setCollection] = useState<WritingCollection>(emptyCollection);
  const [selectedDocumentId, setSelectedDocumentId] = useState("");
  const [selection, setSelection] = useState<Selection>(() => readTreeSelection(session.stableProjectId));
  const [expanded, setExpanded] = useState<Set<string>>(() => readExpandedState(session.stableProjectId));
  const [editorMode, setEditorMode] = useState<"editing" | "viewing">(mode === "READ_ONLY" ? "viewing" : "editing");
  const [status, setStatus] = useState("Consultando documentos del proyecto…");
  const [dirty, setDirty] = useState(false);
  const [savePhase, setSavePhase] = useState<SavePhase>("idle");
  const [busy, setBusy] = useState(false);
  const [fileName, setFileName] = useState("");
  const [query, setQuery] = useState("");
  const [draftCommand, setDraftCommand] = useState<DraftCommand>(null);
  const [draftTitle, setDraftTitle] = useState("");
  const [destination, setDestination] = useState("");
  const [editorialNotesDraft, setEditorialNotesDraft] = useState("");
  const [error, setError] = useState("");
  const [localBackupMessage, setLocalBackupMessage] = useState("");
  const [localBackupBusy, setLocalBackupBusy] = useState(false);
  const [actionMessage, setActionMessage] = useState("");
  const [sourceWorkOptions, setSourceWorkOptions] = useState<{ workId: string; title: string; chapterCount: number; eligibleChapterCount: number; omittedChapters: { label: string; reason: string }[] }[]>([]);
  const [sourceDocuments, setSourceDocuments] = useState<SourceDocument[]>([]);
  const [sourceWorkLinkOpen, setSourceWorkLinkOpen] = useState(false);
  const [sourceWorkToLink, setSourceWorkToLink] = useState("");
  const [sourceEditorialTarget, setSourceEditorialTarget] = useState("");
  const [historyOpen, setHistoryOpen] = useState(false);
  const [selectedHistoryRevisionId, setSelectedHistoryRevisionId] = useState("");
  const [treeCollapsed, setTreeCollapsed] = useState(false);
  const [focusMode, setFocusMode] = useState(false);
  const [history, setHistory] = useState<WritingDocumentVersionList | null>(null);
  const [historyLoading, setHistoryLoading] = useState(false);
  const [historyError, setHistoryError] = useState("");
  const [previewRevision, setPreviewRevision] = useState<WritingDocumentVersion | null>(null);
  const [restoreRevision, setRestoreRevision] = useState<WritingDocumentVersion | null>(null);
  const [restoreExpectedEtag, setRestoreExpectedEtag] = useState("");
  const [restoreBusy, setRestoreBusy] = useState(false);
  const [documentEpoch, setDocumentEpoch] = useState(0);
  const editorRef = useRef<CasualEditorRef>(null);
  const historyTriggerRef = useRef<HTMLButtonElement>(null);
  const historyCloseRef = useRef<HTMLButtonElement>(null);
  const restoredTreeStateRef = useRef(false);
  const activeDocumentIdRef = useRef<string | null>(selectedDocumentId || null);
  activeDocumentIdRef.current = selectedDocumentId || null;
  const source = useMemo(() => new VertoriaWritingFileSource(session.id, session.stableProjectId, crypto.randomUUID()), [session.id, session.stableProjectId]);
  const selectedDocument = documents.find((document) => document.id === selectedDocumentId);
  const selectedWork = selection?.kind === "WORK" ? collection.works.find((work) => work.id === selection.id) : undefined;
  const selectedNode = selection?.kind === "NODE" ? collection.nodes.find((node) => node.id === selection.id) : undefined;
  const selectedNodeSource = selectedNode?.sourceDocumentId ? sourceDocuments.find((item) => item.sourceId === selectedNode.sourceDocumentId) : undefined;
  const linkedEditableNode = selectedNode?.sourceDocumentId
    ? collection.nodes.filter((node) => node.parentId === selectedNode.id && node.kind === "DOCUMENT").sort((a, b) => a.order - b.order || a.id.localeCompare(b.id))[0]
    : undefined;
  const linkedEditableDocumentAvailable = Boolean(linkedEditableNode?.documentId && documents.some((document) => document.id === linkedEditableNode.documentId));
  const visibleDocument = selectedNode?.sourceDocumentId ? undefined : selectedDocument;
  const selectedOrphan = selection?.kind === "ORPHAN" ? documents.find((document) => document.id === selection.id) : undefined;
  const selectedEditorialNotes = selectedWork?.notes ?? selectedNode?.notes ?? "";
  const selectedSourceWorkOption = sourceWorkOptions.find((work) => work.workId === sourceWorkToLink);

  useEffect(() => {
    let live = true;
    void Promise.all([api.projectDiscovery(session.id), api.listSources(session.id)]).then(([result, sources]: [ProjectDiscovery, SourceDocument[]]) => {
      if (!live) return;
      const sourcesById = new Map(sources.map((source) => [source.sourceId, source]));
      setSourceDocuments(sources);
      const options = (result.status !== "STALE" ? result.discovery?.reviewedWorks ?? [] : []).filter((work) => work.reviewStatus === "USER_CONFIRMED" && work.sourceIds.length > 0)
        .map((work) => {
          const omittedChapters = work.sourceIds.flatMap((id) => {
            const source = sourcesById.get(id);
            const label = source?.provenance?.kind === "LEGACY_CANON_CHAPTER" ? source.provenance.legacyChapterId : source?.displayName ?? id;
            if (!source) return [{ label, reason: "SourceDocument no registrado" }];
            if (source.normalization?.status !== "READY") return [{ label, reason: "normalizacion no lista" }];
            if (source.provenance?.kind === "LEGACY_CANON_CHAPTER" && source.provenance.recordKind !== "chapter") return [{ label, reason: `registro ${source.provenance.recordKind ?? "desconocido"}; no es unidad de capitulo` }];
            return [];
          });
          return { workId: work.workId, title: work.title, chapterCount: work.sourceIds.length, eligibleChapterCount: work.sourceIds.length - omittedChapters.length, omittedChapters };
        }).filter((work) => work.eligibleChapterCount > 0);
      setSourceWorkOptions(options);
      setSourceWorkToLink((current) => options.some((work) => work.workId === current) ? current : "");
    }).catch(() => { if (live) setSourceWorkOptions([]); });
    return () => { live = false; };
  }, [session.id]);

  useEffect(() => { setEditorialNotesDraft(selectedEditorialNotes); }, [selection?.kind, selection?.id, collection.revision]);

  useEffect(() => { setDirty(false); setSavePhase("idle"); }, [selectedDocumentId]);
  useEffect(() => { setHistory(null); setHistoryError(""); setHistoryOpen(false); setPreviewRevision(null); setRestoreRevision(null); setRestoreExpectedEtag(""); }, [selectedDocumentId]);

  useEffect(() => {
    if (!historyOpen) return;
    historyCloseRef.current?.focus();
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        setHistoryOpen(false);
        historyTriggerRef.current?.focus();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [historyOpen]);

  useEffect(() => {
    if (mode !== "READ_WRITE" || !selectedDocumentId) return;
    let active = true;
    void source.ensureLease(selectedDocumentId).catch((reason) => { if (active) { setEditorMode("viewing"); setError(reason instanceof Error ? reason.message : "No se pudo obtener la propiedad de edición."); } });
    const timer = window.setInterval(() => { if (active) void source.renewLease(selectedDocumentId).catch((reason) => { if (active) { setEditorMode("viewing"); setError(reason instanceof Error ? reason.message : "Se perdió la propiedad de edición."); } }); }, 20_000);
    return () => { active = false; window.clearInterval(timer); void source.releaseLease(selectedDocumentId); };
  }, [mode, selectedDocumentId, source]);

  async function loadHistory(documentId = selectedDocumentId) {
    if (!documentId) return;
    setHistoryLoading(true); setHistoryError("");
    try {
      const result = await api.listWritingDocumentVersions(session.id, documentId);
      setHistory(result);
      setSelectedHistoryRevisionId(result.versions.find((version) => version.revision === result.currentRevision)?.revisionId ?? result.versions[0]?.revisionId ?? "");
    }
    catch (reason) { setHistoryError(reason instanceof Error ? reason.message : "No se pudo consultar el historial."); }
    finally { setHistoryLoading(false); }
  }

  const reload = useCallback(async (preferredId?: string) => {
    const [list, savedCollection] = await Promise.all([api.listWritingDocuments(session.id), api.getWritingCollection(session.id)]);
    setDocuments(list); setCollection(savedCollection);
    const lastId = preferredId ?? await source.lastOpened();
    const nextId = (lastId && list.some((document) => document.id === lastId) ? lastId : "") || (list.some((document) => document.id === selectedDocumentId) ? selectedDocumentId : "") || list[0]?.id || "";
    setSelectedDocumentId(nextId);
    setFileName(list.find((document) => document.id === nextId)?.name ?? "");
    const node = savedCollection.nodes.find((item) => item.documentId === nextId);
      const savedSelection = readTreeSelection(session.stableProjectId);
      const validSelection = savedSelection && (savedSelection.kind === "WORK"
        ? savedCollection.works.some((work) => work.id === savedSelection.id)
        : savedSelection.kind === "NODE"
          ? savedCollection.nodes.some((item) => item.id === savedSelection.id)
          : list.some((document) => document.id === savedSelection.id));
      setSelection(validSelection ? savedSelection : node ? { kind: "NODE", id: node.id } : nextId ? { kind: "ORPHAN", id: nextId } : null);
      const validTreeIds = new Set([...savedCollection.works.map((work) => work.id), ...savedCollection.nodes.map((item) => item.id)]);
      const restoredExpanded = new Set([...readExpandedState(session.stableProjectId)].filter((id) => validTreeIds.has(id)));
      for (const id of getDocumentAncestors(savedCollection, nextId)) restoredExpanded.add(id);
      setExpanded(restoredExpanded);
      restoredTreeStateRef.current = true;
    setStatus(list.length ? `${list.length} documento${list.length === 1 ? "" : "s"} en el proyecto` : "Aún no hay documentos de escritura.");
  }, [session.id, source, selectedDocumentId]);

  useEffect(() => {
    let live = true;
    void Promise.all([api.listWritingDocuments(session.id), api.getWritingCollection(session.id)]).then(async ([list, savedCollection]) => {
      if (!live) return;
      setDocuments(list); setCollection(savedCollection);
      const lastId = await source.lastOpened();
      const nextId = (lastId && list.some((document) => document.id === lastId) ? lastId : "") || list[0]?.id || "";
      setSelectedDocumentId(nextId); setFileName(list.find((document) => document.id === nextId)?.name ?? "");
      const node = savedCollection.nodes.find((item) => item.documentId === nextId);
      const savedSelection = readTreeSelection(session.stableProjectId);
      const validSelection = savedSelection && (savedSelection.kind === "WORK"
        ? savedCollection.works.some((work) => work.id === savedSelection.id)
        : savedSelection.kind === "NODE"
          ? savedCollection.nodes.some((item) => item.id === savedSelection.id)
          : list.some((document) => document.id === savedSelection.id));
      setSelection(validSelection ? savedSelection : node ? { kind: "NODE", id: node.id } : nextId ? { kind: "ORPHAN", id: nextId } : null);
      const validTreeIds = new Set([...savedCollection.works.map((work) => work.id), ...savedCollection.nodes.map((item) => item.id)]);
      const restoredExpanded = new Set([...readExpandedState(session.stableProjectId)].filter((id) => validTreeIds.has(id)));
      for (const id of getDocumentAncestors(savedCollection, nextId)) restoredExpanded.add(id);
      setExpanded(restoredExpanded);
      restoredTreeStateRef.current = true;
      setStatus(list.length ? `${list.length} documento${list.length === 1 ? "" : "s"} en el proyecto` : "Aún no hay documentos de escritura.");
    }).catch((reason: unknown) => { if (live) { setError(reason instanceof Error ? reason.message : "No se pudo cargar la colección."); setStatus("No se pudo cargar la biblioteca de escritura."); } });
    return () => { live = false; };
  }, [session.id, source]);

  useEffect(() => {
    if (!restoredTreeStateRef.current) return;
    try {
      localStorage.setItem(`vertoria-writing-expanded:${session.stableProjectId}`, JSON.stringify([...expanded]));
      if (selection) localStorage.setItem(`vertoria-writing-selection:${session.stableProjectId}`, JSON.stringify(selection));
      else localStorage.removeItem(`vertoria-writing-selection:${session.stableProjectId}`);
    } catch { /* Browser storage is an enhancement; editorial data remains authoritative. */ }
  }, [expanded, selection, session.stableProjectId]);

  useEffect(() => {
    onFlushAvailable(async () => {
      if ((!dirty && savePhase !== "saving") || mode === "READ_ONLY") return true;
      const documentId = selectedDocumentId;
      const editor = editorRef.current;
      if (!documentId || !editor) return false;
      try {
        await editor.flushSave();
        if (activeDocumentIdRef.current === documentId) { setDirty(false); setSavePhase("saved"); }
        return true;
      } catch {
        if (activeDocumentIdRef.current === documentId) { setDirty(true); setSavePhase("error"); }
        return false;
      }
    });
    return () => onFlushAvailable(async () => true);
  }, [dirty, mode, onFlushAvailable, savePhase, selectedDocumentId]);

  async function refresh(preferredId?: string) {
    try { await reload(preferredId); }
    catch (reason) { setError(reason instanceof Error ? reason.message : "No se pudo actualizar la colección."); }
  }

  async function linkExistingChapters() {
    if (!sourceWorkToLink || !sourceEditorialTarget || mode !== "READ_WRITE" || busy) return;
    setBusy(true); setError(""); setActionMessage("");
    try {
      const updated = await api.linkExistingSourceWork(session.id, sourceWorkToLink, sourceEditorialTarget === "CREATE_NEW" ? undefined : sourceEditorialTarget);
      const linkedWorkId = updated.sourceLinkSummary?.targetEditorialWorkId;
      const linkedWork = updated.works.find((work) => work.id === linkedWorkId) ?? updated.works.find((work) => work.sourceWorkId === sourceWorkToLink);
      setCollection(updated);
      if (linkedWork) { setSelection({ kind: "WORK", id: linkedWork.id }); setExpanded((current) => new Set(current).add(linkedWork.id)); }
      setSourceWorkLinkOpen(false);
      const linkedCount = updated.sourceLinkSummary?.linkedChapterCount ?? 0;
      const existingCount = updated.sourceLinkSummary?.alreadyLinkedChapterCount ?? 0;
      const excluded = updated.sourceLinkSummary?.excludedChapters ?? [];
      const excludedMessage = excluded.length ? ` Se omitieron ${excluded.length}: ${excluded.map((item) => `${item.label} (${item.reason})`).join(", ")}.` : "";
      setActionMessage(`Vinculación completada: ${linkedCount} capítulos añadidos; ${existingCount} ya estaban vinculados.${excludedMessage} Se conservó la obra editorial y el resto de la colección.`);
      setSourceEditorialTarget("");
    } catch (reason) { setError(reason instanceof Error ? reason.message : "No se pudieron vincular los capítulos existentes."); }
    finally { setBusy(false); }
  }

  async function persist(works: EditorialWork[], nodes: EditorialNode[], documentStatuses = collection.documentStatuses ?? {}): Promise<boolean> {
    if (mode === "READ_ONLY") return false;
    setBusy(true); setError("");
    try {
      const saved = await api.updateWritingCollection(session.id, collection.revision, { works, nodes, documentStatuses });
      setCollection(saved);
      return true;
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "No se pudo guardar la organización editorial.");
      if (reason instanceof ApiError && reason.code === "WRITING_COLLECTION_CONFLICT") await refresh();
      return false;
    } finally { setBusy(false); }
  }

  async function saveEditorialNotes(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!selection || mode === "READ_ONLY" || busy || editorialNotesDraft.length > 5_000) return;
    const notes = editorialNotesDraft.trim();
    const works = collection.works.map((work) => selection.kind === "WORK" && work.id === selection.id ? { ...work, notes } : work);
    const nodes = collection.nodes.map((node) => selection.kind === "NODE" && node.id === selection.id ? { ...node, notes } : node);
    if (await persist(works, nodes)) setStatus("Notas editoriales guardadas.");
  }

  async function saveEditorialDocumentStatus(documentId: string, status: EditorialDocumentStatus) {
    if (mode === "READ_ONLY" || busy || !documents.some((document) => document.id === documentId)) return;
    const documentStatuses = { ...(collection.documentStatuses ?? {}), [documentId]: status };
    if (await persist(collection.works, collection.nodes, documentStatuses)) setStatus("Estado editorial guardado.");
  }

  async function saveEditorialUnitType(nodeId: string, unitType: EditorialUnitType) {
    if (mode === "READ_ONLY" || busy) return;
    const nodes = collection.nodes.map((node) => node.id === nodeId ? { ...node, unitType } : node);
    if (await persist(collection.works, nodes)) setStatus("Tipo editorial guardado.");
  }

  async function selectDocument(id: string, nextSelection: Selection = null): Promise<boolean> {
    if (id !== selectedDocumentId) {
      setBusy(true); setError("");
      if ((dirty || savePhase === "saving") && editorMode === "editing") {
        const documentId = selectedDocumentId;
        const editor = editorRef.current;
        if (!editor) { setError("El editor todavía no está listo para confirmar el guardado."); setSavePhase("error"); setBusy(false); return false; }
        try { await editor.flushSave(); if (activeDocumentIdRef.current === documentId) { setDirty(false); setSavePhase("saved"); } }
        catch (reason) { setError(reason instanceof Error ? reason.message : "No se pudo guardar el documento actual."); setSavePhase("error"); setBusy(false); return false; }
      }
      setSelectedDocumentId(id); setFileName(documents.find((document) => document.id === id)?.name ?? "");
      await source.rememberLastOpened(id); setBusy(false);
    }
    setSelection(nextSelection ?? findDocumentSelection(collection, id));
    return true;
  }

  async function createEditableChapterVersion(chapter: EditorialNode, sourceDocument: SourceDocument) {
    if (mode !== "READ_WRITE" || busy || !chapter.sourceDocumentId || chapter.sourceDocumentId !== sourceDocument.sourceId) return;
    setBusy(true); setError(""); setActionMessage("");
    try {
      const preview = await api.sourcePreview(session.id, sourceDocument.sourceId);
      if (preview.sourceId !== sourceDocument.sourceId) throw new Error("La API devolvió una fuente distinta a la seleccionada.");
      if (preview.truncated) throw new Error("El capítulo supera el límite de lectura completa; no se creó una copia parcial.");
      if (!preview.content.trim()) throw new Error("La fuente no contiene texto extraíble para crear una versión editable.");
      const inputFormat: ForeignFormat = sourceDocument.format === "MARKDOWN" ? "md" : "txt";
      const converted = await convertToDocx(new TextEncoder().encode(preview.content), inputFormat);
      if (!converted.byteLength) throw new Error("Casual Docs no produjo un documento editable válido.");
      const safeTitle = chapter.title.replace(/[<>:"/\\|?*]/g, " ").trim().slice(0, 100) || "Capítulo";
      const bytes = new Uint8Array(converted.byteLength); bytes.set(converted);
      const saved = await api.createWritingDocument(session.id, `${safeTitle} - versión editable.docx`, bytes.buffer);
      const siblings = collection.nodes.filter((node) => node.workId === chapter.workId && node.parentId === chapter.id);
      const editableNode: EditorialNode = { id: crypto.randomUUID(), workId: chapter.workId, parentId: chapter.id, kind: "DOCUMENT", title: "Versión editable", order: nextOrder(siblings), unitType: "CHAPTER", documentId: saved.id };
      const updated = await api.updateWritingCollection(session.id, collection.revision, { works: collection.works, nodes: [...collection.nodes, editableNode], documentStatuses: collection.documentStatuses ?? {} });
      setDocuments((current) => [saved, ...current.filter((document) => document.id !== saved.id)]);
      setCollection(updated);
      setSelectedDocumentId(saved.id); setFileName(saved.name); setSelection({ kind: "NODE", id: editableNode.id });
      setExpanded((current) => new Set(current).add(chapter.id));
      await source.rememberLastOpened(saved.id);
      setStatus("Versión editable creada con el contenido de la fuente y vinculada al capítulo.");
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "No se pudo crear la versión editable del capítulo.");
      await refresh();
    } finally { setBusy(false); }
  }

  async function confirmRestoreVersion() {
    const documentId = selectedDocumentId;
    const target = restoreRevision;
    if (!documentId || !target || mode !== "READ_WRITE" || restoreBusy) return;
    setRestoreBusy(true); setError("");
    let pendingFlushed = false;
    try {
      if (dirty || savePhase === "saving") {
        const editor = editorRef.current;
        if (!editor) throw new Error("El editor todavía no está listo para guardar los cambios pendientes.");
        await editor.flushSave();
        pendingFlushed = true;
        if (activeDocumentIdRef.current === documentId) { setDirty(false); setSavePhase("saved"); }
      }
      const current = await api.openWritingDocument(session.id, documentId);
      if (!restoreExpectedEtag || current.etag !== restoreExpectedEtag) {
        setRestoreRevision(null);
        throw new ApiError("El documento cambió mientras revisabas esta versión. El historial se actualizó; selecciona la versión y confirma de nuevo.", "DOCUMENT_SAVE_CONFLICT", 409);
      }
      await api.restoreWritingDocumentVersion(session.id, documentId, target.revision, current.etag, source.clientId, await source.ensureLease(documentId));
      await reload(documentId);
      setDocumentEpoch((value) => value + 1);
      setDirty(false); setSavePhase("saved");
      setRestoreRevision(null); setPreviewRevision(null); setHistoryOpen(true);
      await loadHistory(documentId);
      setStatus(`Versión ${target.revision} recuperada como nueva versión vigente.`);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "No se pudo recuperar la versión.");
      if (reason instanceof ApiError && reason.status === 409) setRestoreRevision(null);
      if (activeDocumentIdRef.current === documentId) { setDirty(pendingFlushed ? false : dirty); setSavePhase(pendingFlushed ? "saved" : "error"); }
      await loadHistory(documentId);
    } finally { setRestoreBusy(false); }
  }

  async function importDocx(file: File | undefined) {
    if (!file || mode === "READ_ONLY") return;
    if (!/\.docx$/i.test(file.name)) { setError("Selecciona un archivo DOCX."); return; }
    if (file.size < 4 || file.size > maxImportedDocxBytes) { setError("El DOCX debe tener contenido y pesar menos de 15 MB."); return; }
    setBusy(true); setError("");
    setStatus("Importando DOCX…");
    try {
      const bytes = await file.arrayBuffer();
      const saved = await api.createWritingDocument(session.id, file.name, bytes);
      const scope = scopeForNewNode();
      if (scope) {
        const siblings = collection.nodes.filter((node) => node.workId === scope.workId && node.parentId === scope.parentId);
        const node: EditorialNode = { id: crypto.randomUUID(), ...scope, kind: "DOCUMENT", title: file.name.replace(/\.docx$/i, ""), order: nextOrder(siblings), unitType: "DOCUMENT", documentId: saved.id };
        try {
          const updated = await api.updateWritingCollection(session.id, collection.revision, { works: collection.works, nodes: [...collection.nodes, node], documentStatuses: collection.documentStatuses ?? {} });
          setCollection(updated);
        } catch (reason) {
          await reload(saved.id);
          await source.rememberLastOpened(saved.id);
          setStatus(`DOCX importado y conservado en «Sin organizar»: ${saved.name}`);
          setError(`El archivo se importó, pero no se pudo asociar a la obra seleccionada. ${reason instanceof Error ? reason.message : "Puedes organizarlo después."}`);
          return;
        }
      }
      await reload(saved.id);
      if (scope) setExpanded((current) => new Set(current).add(scope.parentId ?? scope.workId));
      await source.rememberLastOpened(saved.id);
      setStatus(`Importado y guardado en Vertoria: ${saved.name}`);
    }
    catch (reason) { setError(reason instanceof Error ? reason.message : "No se pudo importar el DOCX."); }
    finally { setBusy(false); }
  }

  async function exportDocx() {
    if (!selectedDocument || busy) return;
    const documentId = selectedDocument.id;
    setBusy(true); setError(""); setActionMessage("");
    try {
      if (savePhase === "error") throw new Error("Hay un error de guardado. Resuélvelo antes de exportar para evitar descargar una versión anterior.");
      if (dirty || savePhase === "saving" || savePhase === "pending") {
        if (mode === "READ_ONLY") throw new Error("Hay cambios sin guardar que no se pueden confirmar en solo lectura.");
        const editor = editorRef.current;
        if (!editor) throw new Error("El editor todavía no está listo para confirmar los cambios.");
        await editor.flushSave();
        if (activeDocumentIdRef.current === documentId) { setDirty(false); setSavePhase("saved"); }
      }
      const current = await api.openWritingDocument(session.id, documentId);
      const blob = new Blob([current.bytes], { type: "application/vnd.openxmlformats-officedocument.wordprocessingml.document" });
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = selectedDocument.name.toLowerCase().endsWith(".docx") ? selectedDocument.name : `${selectedDocument.name}.docx`;
      link.style.display = "none";
      document.body.append(link);
      link.click();
      link.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 0);
      setActionMessage(`Descarga disponible: ${link.download}`);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "No se pudo exportar el DOCX.");
    } finally { setBusy(false); }
  }

  function beginCommand(command: Exclude<DraftCommand, null>) {
    setError(""); setDraftTitle(command === "RENAME" ? selectedWork?.title ?? selectedNode?.title ?? selectedOrphan?.name.replace(/\.docx$/i, "") ?? "" : ""); setDraftCommand(command);
  }

  function scopeForNewNode(): { workId: string; parentId: string | null } | null {
    if (selectedNode?.sourceDocumentId) return null;
    if (selectedWork) return { workId: selectedWork.id, parentId: null };
    if (selectedNode?.kind === "GROUP") return { workId: selectedNode.workId, parentId: selectedNode.id };
    if (selectedNode?.kind === "DOCUMENT") return { workId: selectedNode.workId, parentId: selectedNode.parentId };
    return null;
  }

  async function submitDraft(event: FormEvent<HTMLFormElement>) {
    event.preventDefault(); if (!draftCommand || !draftTitle.trim() || mode === "READ_ONLY" || busy) return;
    const title = draftTitle.trim();
    if (draftCommand === "CREATE_WORK") {
      const works = [...collection.works, { id: crypto.randomUUID(), title, order: nextOrder(collection.works) }];
      setDraftCommand(null); setDraftTitle(""); await persist(works, collection.nodes); return;
    }
    if (draftCommand === "CREATE_GROUP") {
      const scope = scopeForNewNode(); if (!scope) { setError("Selecciona una obra o grupo para crear un grupo."); return; }
      const siblings = collection.nodes.filter((node) => node.workId === scope.workId && node.parentId === scope.parentId);
      const node: EditorialNode = { id: crypto.randomUUID(), ...scope, kind: "GROUP", title, order: nextOrder(siblings), unitType: "FOLDER" };
      setExpanded((current) => new Set(current).add(node.parentId ?? node.workId));
      setDraftCommand(null); setDraftTitle(""); await persist(collection.works, [...collection.nodes, node]); return;
    }
    if (draftCommand === "CREATE_DOCUMENT") {
      const scope = scopeForNewNode(); if (!scope) { setError("Selecciona una obra o grupo para crear un documento."); return; }
      setBusy(true); setError("");
      try {
        const saved = await api.createWritingDocument(session.id, "Manuscrito.docx", createBlankWritingDocx());
        const siblings = collection.nodes.filter((node) => node.workId === scope.workId && node.parentId === scope.parentId);
        const node: EditorialNode = { id: crypto.randomUUID(), ...scope, kind: "DOCUMENT", title, order: nextOrder(siblings), unitType: "DOCUMENT", documentId: saved.id };
        const updated = await api.updateWritingCollection(session.id, collection.revision, { works: collection.works, nodes: [...collection.nodes, node], documentStatuses: collection.documentStatuses ?? {} });
        setCollection(updated); await reload(saved.id); await source.rememberLastOpened(saved.id); setSelection({ kind: "NODE", id: node.id }); setStatus("Documento creado y guardado en Vertoria.");
      } catch (reason) {
        setError(reason instanceof Error ? reason.message : "No se pudo crear el documento. Si aparece en Sin organizar, su archivo se conservó y puede volver a vincularse.");
        await refresh();
      } finally { setBusy(false); setDraftCommand(null); setDraftTitle(""); }
      return;
    }
    if (draftCommand === "RENAME") {
      if (selectedWork) { await persist(collection.works.map((work) => work.id === selectedWork.id ? { ...work, title } : work), collection.nodes); }
      else if (selectedNode) { await persist(collection.works, collection.nodes.map((node) => node.id === selectedNode.id ? { ...node, title } : node)); }
      else if (selectedOrphan) {
        setBusy(true); setError("");
        try { await api.renameWritingDocument(session.id, selectedOrphan.id, title, selectedOrphan.etag, source.clientId, await source.ensureLease(selectedOrphan.id)); await reload(selectedOrphan.id); }
        catch (reason) { setError(reason instanceof Error ? reason.message : "No se pudo renombrar el documento."); }
        finally { setBusy(false); }
      }
      setDraftCommand(null); setDraftTitle("");
    }
  }

  async function renameFile(event: FormEvent<HTMLFormElement>) {
    event.preventDefault(); if (!selectedDocument || mode === "READ_ONLY" || busy) return;
    setBusy(true); setError("");
    try { await api.renameWritingDocument(session.id, selectedDocument.id, fileName, selectedDocument.etag, source.clientId, await source.ensureLease(selectedDocument.id)); await reload(selectedDocument.id); setStatus("Nombre del archivo actualizado; UUID y revisiones conservados."); }
    catch (reason) { setError(reason instanceof Error ? reason.message : "No se pudo renombrar el archivo."); }
    finally { setBusy(false); }
  }

  function orderedWorks() { return [...collection.works].sort((a, b) => a.order - b.order || a.id.localeCompare(b.id)); }
  function orderedNodes(workId: string, parentId: string | null) { return collection.nodes.filter((node) => node.workId === workId && node.parentId === parentId).sort((a, b) => a.order - b.order || a.id.localeCompare(b.id)); }
  function canCreateUnderSelection() { return Boolean(scopeForNewNode()); }

  async function moveOrder(direction: -1 | 1) {
    if (!selection || mode === "READ_ONLY") return;
    if (selection.kind === "WORK") {
      const list = orderedWorks(); const index = list.findIndex((work) => work.id === selection.id); const other = list[index + direction]; if (!other) return;
      const current = list[index]!; await persist(collection.works.map((work) => work.id === current.id ? { ...work, order: other.order } : work.id === other.id ? { ...work, order: current.order } : work), collection.nodes); return;
    }
    const node = collection.nodes.find((item) => item.id === selection.id); if (!node) return;
    if (node.sourceDocumentId) return;
    const list = orderedNodes(node.workId, node.parentId); const index = list.findIndex((item) => item.id === node.id); const other = list[index + direction]; if (!other) return;
    await persist(collection.works, collection.nodes.map((item) => item.id === node.id ? { ...item, order: other.order } : item.id === other.id ? { ...item, order: node.order } : item));
  }

  function descendantsOf(nodeId: string): Set<string> {
    const result = new Set<string>([nodeId]); let changed = true;
    while (changed) { changed = false; for (const node of collection.nodes) if (node.parentId && result.has(node.parentId) && !result.has(node.id)) { result.add(node.id); changed = true; } }
    return result;
  }

  function destinationOptions(): { value: string; label: string }[] {
    if (!selection || selection.kind === "WORK") return [];
    const selectedNode = collection.nodes.find((node) => node.id === selection.id);
    const selectedDoc = selection.kind === "ORPHAN" ? documents.find((doc) => doc.id === selection.id) : undefined;
    if (!selectedNode && !selectedDoc) return [];
    const excluded = selectedNode?.kind === "GROUP" ? descendantsOf(selectedNode.id) : new Set<string>();
    const options: { value: string; label: string }[] = [];
    for (const work of orderedWorks()) {
      options.push({ value: `work:${work.id}`, label: `${work.title} · raíz` });
      for (const group of collection.nodes.filter((node) => node.workId === work.id && node.kind === "GROUP").sort((a, b) => a.order - b.order)) {
        if (!excluded.has(group.id) && group.id !== selectedNode?.parentId) options.push({ value: `group:${group.id}`, label: `${work.title} / ${nodePath(group, collection.nodes)}` });
      }
    }
    return options;
  }

  async function moveSelection() {
    if (!selection || !destination || mode === "READ_ONLY") return;
    const [targetType, targetId] = destination.split(":");
    const targetGroup = targetType === "group" ? collection.nodes.find((node) => node.id === targetId && node.kind === "GROUP") : undefined;
    const targetWork = targetType === "work" ? collection.works.find((work) => work.id === targetId) : targetGroup ? collection.works.find((work) => work.id === targetGroup.workId) : undefined;
    if (!targetWork) { setError("El destino ya no existe."); return; }
    const parentId = targetGroup?.id ?? null;
    const movingNode = selection.kind === "NODE" ? collection.nodes.find((node) => node.id === selection.id) : undefined;
    if (movingNode?.sourceDocumentId) return;
    if (movingNode?.kind === "GROUP" && descendantsOf(movingNode.id).has(parentId ?? "")) { setError("No se puede mover un grupo dentro de sí mismo o de un descendiente."); return; }
    const siblings = collection.nodes.filter((node) => node.workId === targetWork.id && node.parentId === parentId && node.id !== movingNode?.id);
    if (!movingNode) {
      const document = documents.find((item) => item.id === selection.id); if (!document) return;
      const node: EditorialNode = { id: crypto.randomUUID(), workId: targetWork.id, parentId, kind: "DOCUMENT", title: document.name.replace(/\.docx$/i, ""), order: nextOrder(siblings), unitType: "DOCUMENT", documentId: document.id };
      await persist(collection.works, [...collection.nodes, node]); setSelection({ kind: "NODE", id: node.id }); setDestination(""); return;
    }
    const subtree = descendantsOf(movingNode.id);
    const nodes = collection.nodes.map((node) => subtree.has(node.id) ? { ...node, workId: targetWork.id, ...(node.id === movingNode.id ? { parentId, order: nextOrder(siblings) } : {}) } : node);
    await persist(collection.works, nodes); setDestination("");
  }

  async function removeEmptyGroup() {
    if (!selectedNode || selectedNode.kind !== "GROUP" || selectedNode.sourceDocumentId || collection.nodes.some((node) => node.parentId === selectedNode.id) || mode === "READ_ONLY") return;
    await persist(collection.works, collection.nodes.filter((node) => node.id !== selectedNode.id)); setSelection(null);
  }

  const filtered = useMemo(() => buildSearchIndex(documents, collection, query), [documents, collection, query]);
  const selectedDocumentNode = collection.nodes.find((node) => node.kind === "DOCUMENT" && node.documentId === selectedDocumentId);
  const selectedDocumentStatus = collection.documentStatuses?.[selectedDocumentId] ?? "PENDING";
  const selectedWorkForDocument = selectedDocumentNode ? collection.works.find((work) => work.id === selectedDocumentNode.workId) : undefined;
  const workDocumentOrder = selectedWorkForDocument ? getWorkDocumentOrder(collection, selectedWorkForDocument.id, documents) : [];
  const currentWorkIndex = workDocumentOrder.indexOf(selectedDocumentId);
  const currentDocumentPosition = currentWorkIndex >= 0 ? currentWorkIndex + 1 : 0;
  const editorialPath = selectedDocument ? getDocumentEditorialPath(collection, selectedDocument.id) : [];

  async function navigateWorkDocument(offset: -1 | 1) {
    if (!selectedWorkForDocument || currentWorkIndex < 0 || busy) return;
    const targetId = workDocumentOrder[currentWorkIndex + offset];
    if (!targetId) return;
    const target = collection.nodes.find((node) => node.kind === "DOCUMENT" && node.documentId === targetId);
    if (target) for (const ancestorId of getDocumentAncestors(collection, targetId)) setExpanded((current) => new Set(current).add(ancestorId));
    await selectDocument(targetId, target ? { kind: "NODE", id: target.id } : { kind: "ORPHAN", id: targetId });
  }

  function renderNode(node: EditorialNode, depth: number): React.ReactNode {
    const isOpen = expanded.has(node.id) || (query.trim() && filtered.visibleGroups.has(node.id));
    const children = orderedNodes(node.workId, node.id).filter((item) => filtered.visibleNodes.has(item.id));
    const document = node.kind === "DOCUMENT" ? documents.find((item) => item.id === node.documentId) : undefined;
    if (node.kind === "DOCUMENT" && !document) return null;
    return <div key={node.id} className="writing-tree-branch">
      <div className={`writing-tree-row ${selection?.kind === "NODE" && selection.id === node.id ? "is-selected" : ""}`} style={{ "--tree-depth": depth } as React.CSSProperties}>
        {node.kind === "GROUP" && children.length > 0 ? <button type="button" className="writing-tree-disclosure" aria-label={`${isOpen ? "Contraer" : "Expandir"} ${node.title}`} aria-expanded={Boolean(isOpen)} onClick={() => setExpanded((current) => { const next = new Set(current); if (next.has(node.id)) next.delete(node.id); else next.add(node.id); return next; })}>{isOpen ? "▾" : "▸"}</button> : <span className="writing-tree-leaf" aria-hidden="true">·</span>}
      <button type="button" className="writing-tree-select" aria-current={selection?.kind === "NODE" && selection.id === node.id ? "true" : undefined} onClick={() => { if (document) void selectDocument(document.id, { kind: "NODE", id: node.id }); else setSelection({ kind: "NODE", id: node.id }); }} title={node.title}><span>{node.title}</span><small>{node.parentId && collection.nodes.some((parent) => parent.id === node.parentId && parent.sourceDocumentId) ? "Versión editable" : `${editorialUnitTypeLabel(node)}${node.sourceDocumentId ? " · Fuente vinculada" : ""}`}</small></button>
      </div>
      {node.kind === "GROUP" && isOpen && children.map((child) => renderNode(child, depth + 1))}
    </div>;
  }

  const commandLabel = draftCommand === "CREATE_WORK" ? "Crear obra" : draftCommand === "CREATE_GROUP" ? "Crear grupo" : draftCommand === "CREATE_DOCUMENT" ? "Crear documento" : "Guardar título";
  const saveStatusText = savePhase === "saving" ? "Guardando" : savePhase === "error" ? "Error al guardar" : dirty ? "Cambios pendientes" : savePhase === "saved" ? "Guardado" : status;
  const backupLocalDraft = async () => {
    setLocalBackupMessage("");
    setLocalBackupBusy(true);
    try {
      const backup = await readLocalRecoveryBackup();
      if (!backup) {
        setLocalBackupMessage("No se encontró un borrador local del SDK. No se modificó el almacén.");
        return;
      }
      downloadLocalRecoveryBackup(backup);
      setLocalBackupMessage(`Respaldo descargado: ${backup.suggestedName}. Su documento de origen no está identificado; no se aplicó al archivo seleccionado.`);
    } catch (reason) {
      setLocalBackupMessage(reason instanceof Error ? reason.message : "No se pudo validar el borrador; el almacén no se modificó.");
    } finally {
      setLocalBackupBusy(false);
    }
  };

  return <section className={`writing-workspace${treeCollapsed ? " is-tree-collapsed" : ""}${focusMode ? " is-focus-mode" : ""}${(localBackupMessage || sourceWorkLinkOpen || error || (focusMode && !selectedDocument)) ? " has-feedback" : ""}`} aria-labelledby="writing-title">
    <div className="writing-heading"><div><div className="eyebrow">HISTORIA · DOCUMENTOS</div><h1 id="writing-title">Escritura</h1></div><span className="readonly-tag">{mode === "READ_ONLY" ? "READ ONLY" : "READ / WRITE"}</span></div>
    <div className="writing-toolbar" aria-label="Herramientas de Escritura">
      <div className="writing-toolbar-actions">
        <button type="button" className="text-button writing-presentation-toggle writing-tree-toggle" aria-expanded={!treeCollapsed} onClick={() => setTreeCollapsed((value) => !value)}>{treeCollapsed ? "Mostrar colección" : "Ocultar colección"}</button>
        {!focusMode && <button type="button" className="text-button writing-presentation-toggle writing-focus-toggle" aria-pressed={false} onClick={() => setFocusMode(true)}>Modo concentración</button>}
      </div>
      <div className="writing-toolbar-groups">
        <details className="writing-menu writing-archive-menu"><summary>Archivo</summary><div className="writing-menu-content" role="group" aria-label="Acciones de archivo">
          <button type="button" className="text-button" onClick={() => void backupLocalDraft()} disabled={localBackupBusy} title="Descarga una copia del borrador de recuperación sin modificar tu documento actual.">{localBackupBusy ? "Validando borrador…" : "Respaldar borrador local"}</button>
          <label className={`text-button writing-import ${mode === "READ_ONLY" || busy ? "is-disabled" : ""}`}>Importar DOCX<input type="file" accept=".docx,application/vnd.openxmlformats-officedocument.wordprocessingml.document" disabled={mode === "READ_ONLY" || busy} onChange={(event) => { const file = event.currentTarget.files?.[0]; void importDocx(file); event.currentTarget.value = ""; }} /></label>
          {visibleDocument && <><button type="button" className="text-button" disabled={busy} onClick={() => void exportDocx()}>Exportar DOCX</button><form onSubmit={(event) => void renameFile(event)}><label htmlFor="writing-document-name">Nombre físico del DOCX</label><input id="writing-document-name" className="studio-form-control" value={fileName} disabled={mode === "READ_ONLY" || busy} onChange={(event) => setFileName(event.target.value)} /><button className="secondary-button" type="submit" disabled={mode === "READ_ONLY" || busy || !fileName.trim()}>Renombrar archivo</button></form></>}
        </div></details>
        <details className="writing-menu writing-organization-menu"><summary>Organizar</summary><div className="writing-menu-content writing-organization-actions" role="group" aria-label="Acciones de organización">
          <button type="button" className="text-button" disabled={mode === "READ_ONLY" || busy} onClick={() => beginCommand("CREATE_WORK")}>Nueva obra</button>
          <button type="button" className="text-button" disabled={mode === "READ_ONLY" || busy} onClick={() => { setFocusMode(false); setSourceWorkLinkOpen((open) => !open); }}>Vincular capítulos existentes</button>
          <details className="writing-menu writing-selection-menu"><summary>Acciones de selección</summary><div className="writing-menu-content writing-selection-actions" role="group" aria-label="Acciones editoriales">
            <button type="button" className="text-button" disabled={mode === "READ_ONLY" || busy || !canCreateUnderSelection()} onClick={() => beginCommand("CREATE_GROUP")}>+ Grupo</button>
            <button type="button" className="text-button" disabled={mode === "READ_ONLY" || busy || !canCreateUnderSelection()} onClick={() => beginCommand("CREATE_DOCUMENT")}>+ Documento</button>
            <button type="button" className="text-button" disabled={mode === "READ_ONLY" || busy || !selection || Boolean(selectedNode?.sourceDocumentId)} onClick={() => beginCommand("RENAME")}>Renombrar</button>
            <button type="button" className="text-button" aria-label="Mover arriba" disabled={mode === "READ_ONLY" || busy || !selection || !canMoveUp(selection, collection)} onClick={() => void moveOrder(-1)}>↑</button>
            <button type="button" className="text-button" aria-label="Mover abajo" disabled={mode === "READ_ONLY" || busy || !selection || !canMoveDown(selection, collection)} onClick={() => void moveOrder(1)}>↓</button>
            {selectedNode?.kind === "GROUP" && <button type="button" className="text-button" title={selectedNode.sourceDocumentId ? "La referencia al capítulo registrado se conserva" : collection.nodes.some((node) => node.parentId === selectedNode.id) ? "El grupo contiene elementos" : "Eliminar grupo vacío"} disabled={mode === "READ_ONLY" || busy || Boolean(selectedNode.sourceDocumentId) || collection.nodes.some((node) => node.parentId === selectedNode.id)} onClick={() => void removeEmptyGroup()}>Eliminar vacío</button>}
            {selection && selection.kind !== "WORK" && !selectedNode?.sourceDocumentId && <div className="writing-move-control"><label htmlFor="writing-move-destination">Mover selección a</label><select id="writing-move-destination" className="studio-form-control" value={destination} disabled={mode === "READ_ONLY" || busy || destinationOptions().length === 0} onChange={(event) => setDestination(event.target.value)}><option value="">Elegir destino…</option>{destinationOptions().map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}</select><button type="button" className="text-button" disabled={mode === "READ_ONLY" || busy || !destination} onClick={() => void moveSelection()}>Mover</button></div>}
          </div></details>
        </div></details>
        {visibleDocument && <div className="writing-mode"><label htmlFor="writing-mode-select">Modo</label><select id="writing-mode-select" className="studio-form-control" value={mode === "READ_ONLY" ? "viewing" : editorMode} disabled={busy || mode === "READ_ONLY"} onChange={(event) => setEditorMode(event.target.value as "editing" | "viewing")}><option value="editing">Edición</option><option value="viewing">Solo lectura</option></select></div>}
        {visibleDocument && <button ref={historyTriggerRef} type="button" className="text-button writing-history-trigger" aria-label={historyOpen ? "Cerrar historial de versiones" : "Historial de versiones"} title="Historial de versiones" aria-expanded={historyOpen} aria-controls="writing-version-history" onClick={() => { const next = !historyOpen; setHistoryOpen(next); if (next) void loadHistory(); else historyTriggerRef.current?.focus(); }}><span aria-hidden="true">◷</span><span>Historial</span></button>}
      </div>
    </div>
    {(localBackupMessage || sourceWorkLinkOpen || error || (focusMode && !selectedDocument)) && <div className="writing-feedback-area">
      {localBackupMessage && <p className="writing-save-state" role="status" aria-live="polite">{localBackupMessage}</p>}
      {sourceWorkLinkOpen && <form className="writing-source-link-panel" onSubmit={(event) => { event.preventDefault(); void linkExistingChapters(); }}>
        <h2>Vincular capítulos existentes</h2>
        {sourceWorkOptions.length ? <>
          <div className="writing-source-link-fields">
            <label htmlFor="writing-source-work-link">Work de origen<select id="writing-source-work-link" className="studio-form-control" value={sourceWorkToLink} disabled={mode === "READ_ONLY" || busy} onChange={(event) => { setSourceWorkToLink(event.target.value); setSourceEditorialTarget(""); }}><option value="">Selecciona una Work confirmada</option>{sourceWorkOptions.map((work) => <option key={work.workId} value={work.workId}>{work.title} · {work.eligibleChapterCount} de {work.chapterCount} capítulos</option>)}</select></label>
            <label htmlFor="writing-editorial-work-target">Obra editorial de destino<select id="writing-editorial-work-target" className="studio-form-control" value={sourceEditorialTarget} disabled={mode === "READ_ONLY" || busy || !sourceWorkToLink} onChange={(event) => setSourceEditorialTarget(event.target.value)}><option value="">Selecciona un destino</option>{collection.works.map((work) => <option key={work.id} value={work.id} disabled={Boolean(work.sourceWorkId && work.sourceWorkId !== sourceWorkToLink)}>{work.title} · {collection.nodes.filter((node) => node.workId === work.id).length} unidades{work.sourceWorkId && work.sourceWorkId !== sourceWorkToLink ? " · ya vinculada a otra Work" : ""}</option>)}<option value="CREATE_NEW" disabled={collection.works.some((work) => work.sourceWorkId === sourceWorkToLink)}>Crear una obra editorial nueva</option></select></label>
          </div>
          <div className="writing-source-link-summary" aria-live="polite">{selectedSourceWorkOption ? <><strong>{selectedSourceWorkOption.eligibleChapterCount} capítulos disponibles. {selectedSourceWorkOption.omittedChapters.length} documento{selectedSourceWorkOption.omittedChapters.length === 1 ? "" : "s"} excluido{selectedSourceWorkOption.omittedChapters.length === 1 ? "" : "s"}.</strong>{selectedSourceWorkOption.omittedChapters.length > 0 && <details><summary>Consultar detalles de exclusión</summary><ul>{selectedSourceWorkOption.omittedChapters.map((item) => <li key={item.label}><strong>{item.label}</strong>: {item.reason}. Se conserva su estado y no se selecciona automáticamente para adaptación.</li>)}</ul></details>}</> : <span>Selecciona una Work para consultar los capítulos disponibles.</span>}</div>
          <div className="writing-source-link-actions"><button type="button" className="text-button" disabled={busy} onClick={() => { setSourceWorkLinkOpen(false); setSourceEditorialTarget(""); }}>Cancelar</button><button type="submit" className="primary-button compact" disabled={mode === "READ_ONLY" || busy || !sourceWorkToLink || !sourceEditorialTarget}>{busy ? "Vinculando…" : "Vincular capítulos"}</button></div>
        </> : <><p>No hay Works confirmadas con capítulos disponibles y normalizados.</p><div className="writing-source-link-actions"><button type="button" className="text-button" onClick={() => setSourceWorkLinkOpen(false)}>Cancelar</button></div></>}
      </form>}
      {error && <div className="error-panel writing-error" role="alert"><span>!</span><div><strong>No se pudo completar la operación</strong><p>{error}</p></div></div>}
      {focusMode && !selectedDocument && <button type="button" className="text-button writing-focus-toggle-empty" aria-pressed="true" onClick={() => setFocusMode(false)}>Salir de concentración</button>}
    </div>}
    <div className="writing-layout">
      <aside className="writing-collection" aria-label="Colección editorial">
        <div className="writing-collection-heading"><div><strong>Colección editorial</strong><span>{collection.works.length} obras</span></div><label className="writing-search">Buscar títulos<input className="studio-form-control" type="search" value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Obras, grupos o documentos" /></label></div>
        {draftCommand && <form className="writing-command-form" onSubmit={(event) => void submitDraft(event)}><label htmlFor="writing-draft-title">{draftCommand === "CREATE_WORK" ? "Nombre de la obra" : draftCommand === "CREATE_GROUP" ? "Nombre del grupo" : draftCommand === "CREATE_DOCUMENT" ? "Título editorial" : "Nuevo título"}</label><input id="writing-draft-title" className="studio-form-control" autoFocus maxLength={160} value={draftTitle} onChange={(event) => setDraftTitle(event.target.value)} disabled={busy || mode === "READ_ONLY"} /><div><button type="submit" className="primary-button compact" disabled={busy || mode === "READ_ONLY" || !draftTitle.trim()}>{busy ? "Guardando…" : commandLabel}</button><button type="button" className="text-button" disabled={busy} onClick={() => setDraftCommand(null)}>Cancelar</button></div></form>}
        <div className="writing-tree" role="tree" aria-label="Obras, grupos y documentos">
          {!collection.works.length && <div className="writing-collection-empty-state"><p className="writing-collection-empty">Todavía no hay obras. Crea una obra o conserva tus documentos en «Sin organizar».</p>{mode === "READ_WRITE" && <button type="button" className="primary-button compact writing-create-first-work" disabled={busy} onClick={() => beginCommand("CREATE_WORK")}>Crear primera obra</button>}</div>}
          {orderedWorks().filter((work) => filtered.visibleWorks.has(work.id)).map((work) => {
            const isOpen = expanded.has(work.id) || (query.trim() && filtered.visibleWorks.has(work.id));
            const children = orderedNodes(work.id, null).filter((node) => filtered.visibleNodes.has(node.id));
            return <div className="writing-tree-work" role="treeitem" aria-expanded={Boolean(isOpen)} key={work.id}>
              <div className={`writing-tree-row writing-tree-work-row ${selection?.kind === "WORK" && selection.id === work.id ? "is-selected" : ""}`}>
                <button type="button" className="writing-tree-disclosure" aria-label={`${isOpen ? "Contraer" : "Expandir"} ${work.title}`} aria-expanded={Boolean(isOpen)} onClick={() => setExpanded((current) => { const next = new Set(current); if (next.has(work.id)) next.delete(work.id); else next.add(work.id); return next; })}>{isOpen ? "▾" : "▸"}</button>
                <button type="button" className="writing-tree-select" aria-current={selection?.kind === "WORK" && selection.id === work.id ? "true" : undefined} onClick={() => setSelection({ kind: "WORK", id: work.id })} title={work.title}><span>{work.title}</span><small>{work.sourceWorkId ? "Obra · capítulos vinculados" : "Obra"}</small></button>
              </div>
              {isOpen && children.map((node) => renderNode(node, 1))}
            </div>;
          })}
          {documents.filter((document) => !collection.nodes.some((node) => node.documentId === document.id) && filtered.visibleOrphans.has(document.id)).length > 0 && <div className="writing-tree-work" role="treeitem" aria-expanded="true"><div className="writing-tree-row writing-tree-work-row"><span className="writing-tree-disclosure" aria-hidden="true">·</span><span className="writing-tree-section-label">Sin organizar</span></div>{documents.filter((document) => !collection.nodes.some((node) => node.documentId === document.id) && filtered.visibleOrphans.has(document.id)).map((document) => <div className={`writing-tree-row writing-tree-orphan ${selection?.kind === "ORPHAN" && selection.id === document.id ? "is-selected" : ""}`} style={{ "--tree-depth": 1 } as React.CSSProperties} key={document.id}><span className="writing-tree-leaf" aria-hidden="true">·</span><button type="button" className="writing-tree-select" aria-current={selection?.kind === "ORPHAN" && selection.id === document.id ? "true" : undefined} onClick={() => void selectDocument(document.id, { kind: "ORPHAN", id: document.id })} title={document.id}><span>{document.name.replace(/\.docx$/i, "")}</span><small>Documento</small></button></div>)}</div>}
          {!documents.length && !collection.works.length && <p className="writing-collection-empty">No hay documentos todavía.</p>}
        </div>
      </aside>
      <main className="writing-editor-column">
        {visibleDocument && <nav className="writing-document-context" aria-label="Contexto editorial del documento">
          {actionMessage && <span className="writing-save-state" role="status" aria-live="polite">{actionMessage}</span>}
          {focusMode && <button type="button" className="text-button writing-presentation-toggle writing-focus-toggle" aria-pressed="true" onClick={() => setFocusMode(false)}>Salir de concentración</button>}
          {focusMode && <span className="writing-focus-mode-indicator">{mode === "READ_ONLY" ? "READ ONLY" : "READ / WRITE"}</span>}
          <div className="writing-editorial-path" aria-label="Ubicación editorial">
            {editorialPath.length ? editorialPath.map((part, index) => <Fragment key={`${index}:${part}`}>{index > 0 && <span aria-hidden="true">/</span>}<span title={part}>{part}</span></Fragment>) : <><span>Sin organizar</span><span aria-hidden="true">/</span><span title={visibleDocument.name}>{visibleDocument.name.replace(/\.docx$/i, "")}</span></>}
          </div>
          {selectedWorkForDocument ? <div className="writing-document-sequence">
            <button type="button" className="text-button" disabled={busy || currentWorkIndex <= 0} onClick={() => void navigateWorkDocument(-1)} aria-label="Documento anterior">← Anterior</button>
            <span aria-live="polite">Documento {currentDocumentPosition} de {workDocumentOrder.length}</span>
            <button type="button" className="text-button" disabled={busy || currentWorkIndex < 0 || currentWorkIndex >= workDocumentOrder.length - 1} onClick={() => void navigateWorkDocument(1)} aria-label="Documento siguiente">Siguiente →</button>
          </div> : <span className="writing-document-sequence" aria-live="polite">Documento sin obra asignada</span>}
          <p className="writing-save-state" data-save-state={savePhase} role="status" aria-live="polite">{saveStatusText}</p>
        </nav>}
        <div className={`writing-editor-work-area${historyOpen && selectedDocument ? " has-history" : ""}`}>
          <div className="writing-editor-frame" data-theme="dark" aria-label="Superficie documental">
          {selectedNode?.sourceDocumentId ? <article className="writing-linked-source-card" aria-label={`Capítulo vinculado ${selectedNode.title}`}>
            <div className="writing-linked-source-heading"><div><span className="eyebrow">CAPÍTULO VINCULADO</span><h2>{selectedNode.title}</h2></div><span className="readonly-tag">FUENTE PROTEGIDA</span></div>
            <p className="writing-linked-source-state">Consulta el capítulo original protegido o abre su versión editable.</p>
            {selectedNodeSource ? <div className="writing-linked-source-actions"><button type="button" className="secondary-button writing-linked-source-action" disabled={!onOpenSource} onClick={() => onOpenSource?.(selectedNodeSource.sourceId)}>Abrir fuente original</button>{linkedEditableNode ? linkedEditableDocumentAvailable ? <button type="button" className="primary-button writing-linked-source-action" onClick={() => void selectDocument(linkedEditableNode.documentId!, { kind: "NODE", id: linkedEditableNode.id })}>Abrir versión editable</button> : <span role="status">La versión asociada no está disponible; no se creará otra copia.</span> : <button type="button" className="primary-button writing-linked-source-action" disabled={mode === "READ_ONLY" || busy} onClick={() => void createEditableChapterVersion(selectedNode, selectedNodeSource)}>{busy ? "Creando versión…" : "Crear versión editable"}</button>}</div> : <p role="status">La referencia a la fuente no está disponible en el catálogo actual.</p>}
          </article> : selectedDocument ? <CasualEditor key={`${selectedDocument.id}:${documentEpoch}`} ref={editorRef} fileSource={source} docId={selectedDocument.id} documentMode={mode === "READ_ONLY" ? "viewing" : editorMode} autosave={mode === "READ_WRITE" && editorMode === "editing"} autosaveInterval={3000} features={{ titleBar: false, panelRail: false }} docxEditorProps={{ i18n: casualDocsEsMx }} onDirtyChange={(nextDirty) => {
            if (activeDocumentIdRef.current !== selectedDocument.id) return;
            setDirty(nextDirty);
            if (nextDirty) setSavePhase("pending");
            else setSavePhase((current) => current === "saved" || current === "error" ? current : "idle");
          }} onAutosaveState={(state) => {
            if (activeDocumentIdRef.current !== selectedDocument.id) return;
            if (state.status === "saving") setSavePhase("saving");
            else if (state.status === "saved" && state.lastSavedAt) { setDirty(false); setSavePhase("saved"); }
            else if (state.status === "error") { setDirty(true); setSavePhase("error"); }
          }} onError={(reason) => { if (activeDocumentIdRef.current === selectedDocument.id) { setError(reason.message); setDirty(true); setSavePhase("error"); } }} /> : <div className="writing-editor-empty"><strong>Escritura del proyecto</strong><p>Selecciona un documento o crea uno desde una obra.</p></div>}
          </div>
          {historyOpen && selectedDocument && <aside id="writing-version-history" className="writing-version-history" aria-label={`Historial de versiones de ${selectedDocument.name}`}>
          <div className="writing-version-history-heading"><div><strong>Historial de versiones</strong><small>{selectedDocument.name}</small></div><button ref={historyCloseRef} type="button" className="text-button" aria-label="Cerrar historial" onClick={() => { setHistoryOpen(false); historyTriggerRef.current?.focus(); }}>Cerrar</button></div>
          {historyLoading ? <p role="status">Consultando revisiones…</p> : historyError ? <p className="writing-version-error" role="alert">{historyError}</p> : !history?.versions.length ? <p>No hay revisiones disponibles.</p> : <ol className="writing-version-list">{history.versions.map((version) => <li key={version.revisionId} className={`${version.revision === history.currentRevision ? "is-current" : ""}${version.revisionId === selectedHistoryRevisionId ? " is-selected" : ""}`}>
            <button type="button" className="writing-version-select" aria-pressed={version.revisionId === selectedHistoryRevisionId} onClick={() => setSelectedHistoryRevisionId(version.revisionId)}><strong>Versión {version.revision}{version.revision === history.currentRevision ? <span className="writing-version-current">Vigente</span> : null}</strong><time dateTime={version.savedAt}>{formatVersionDate(version.savedAt)}</time><small>{versionReasonLabel(version.reason)} · ID {version.revisionId}</small>{version.reason === "RESTORE" && <small>Recuperada desde la versión {version.restoredFromRevision}</small>}</button>
            <div className="writing-version-actions"><button type="button" className="text-button" onClick={() => setPreviewRevision(version)}>Previsualizar</button>{version.revision !== history.currentRevision && <button type="button" className="text-button" disabled={mode === "READ_ONLY" || restoreBusy} onClick={() => { setRestoreExpectedEtag(history.currentEtag); setRestoreRevision(version); setError(""); }}>Recuperar</button>}</div>
          </li>)}</ol>}
          </aside>}
        </div>
      </main>
      <aside className="writing-inspector" aria-label="Inspector contextual">
        <details className="writing-inspector-panel" open>
          <summary>Inspector</summary>
          <div className="writing-inspector-body">
            {!selection && <p className="writing-inspector-empty">Selecciona una obra, capítulo o documento para ver sus propiedades.</p>}
            {selectedWork && <section className="writing-inspector-section"><span>Obra</span><strong>{selectedWork.title}</strong></section>}
            {selectedNode && <section className="writing-inspector-section">
              <span>{selectedNode.kind === "GROUP" ? "Unidad editorial" : "Documento editorial"}</span><strong>{selectedNode.title}</strong>
              <label className="writing-editorial-unit-type">Tipo editorial<select aria-label="Tipo editorial" className="studio-form-control" value={editorialUnitTypeFor(selectedNode)} disabled={mode === "READ_ONLY" || busy} onChange={(event) => void saveEditorialUnitType(selectedNode.id, event.target.value as EditorialUnitType)}>{editorialUnitTypes.filter((option) => option.kind === selectedNode.kind).map((option) => <option key={`${option.kind}:${option.value}`} value={option.value}>{option.label}</option>)}</select></label>
            </section>}
            {visibleDocument && <section className="writing-inspector-section">
              <span>Estado editorial</span><label className="writing-document-status"><span className="sr-only">Estado</span><select aria-label="Estado editorial" className="studio-form-control" value={selectedDocumentStatus} disabled={mode === "READ_ONLY" || busy} onChange={(event) => void saveEditorialDocumentStatus(visibleDocument.id, event.target.value as EditorialDocumentStatus)}>{editorialDocumentStatuses.map((item) => <option key={item.value} value={item.value}>{item.label}</option>)}</select></label>
              <small>Archivo DOCX</small><strong className="writing-inspector-breakable">{visibleDocument.name}</strong>
              <small>Ubicación editorial</small><p className="writing-inspector-path">{editorialPath.join(" / ") || "Sin organizar"}</p>
            </section>}
            {selectedNode?.sourceDocumentId && <section className="writing-inspector-section"><span>Fuente original</span>{selectedNodeSource ? <><strong className="writing-inspector-breakable">{selectedNodeSource.displayName}</strong><small>{linkedChapterStatusLabel(selectedNodeSource)}</small><small>{selectedNodeSource.format}{selectedNodeSource.provenance?.kind === "LEGACY_CANON_CHAPTER" ? ` · ${selectedNodeSource.provenance.legacyChapterId} · orden ${selectedNodeSource.provenance.ordinal}` : ""}</small></> : <p>La referencia no está disponible en el catálogo actual.</p>}</section>}
            {selection && selection.kind !== "ORPHAN" && <form className="writing-editorial-notes" onSubmit={(event) => void saveEditorialNotes(event)}>
              <label htmlFor="writing-editorial-notes">Sinopsis y notas editoriales</label>
              <textarea id="writing-editorial-notes" className="studio-form-control" value={editorialNotesDraft} maxLength={5_000} rows={6} placeholder="Apunta la sinopsis, intención o pendientes de esta unidad." disabled={mode === "READ_ONLY" || busy} onChange={(event) => setEditorialNotesDraft(event.target.value)} />
              <div className="writing-editorial-notes-footer"><small>{editorialNotesDraft.length}/5000</small><button type="submit" className="secondary-button" disabled={mode === "READ_ONLY" || busy || editorialNotesDraft === selectedEditorialNotes}>{busy ? "Guardando…" : "Guardar notas"}</button></div>
            </form>}
          </div>
        </details>
      </aside>
    </div>
    {previewRevision && selectedDocument && <div className="writing-version-preview-backdrop"><section className="writing-version-preview" role="dialog" aria-modal="true" aria-labelledby="writing-version-preview-title"><header><div><h2 id="writing-version-preview-title">Previsualización · Versión {previewRevision.revision}</h2><time dateTime={previewRevision.savedAt}>{formatVersionDate(previewRevision.savedAt)}</time></div><button type="button" className="text-button" onClick={() => setPreviewRevision(null)}>Cerrar</button></header><p>Documento histórico en solo lectura. El manuscrito vigente no cambia.</p><div className="writing-version-preview-editor"><HistoricalVersionPreview sessionId={session.id} documentId={selectedDocument.id} documentName={selectedDocument.name} version={previewRevision} /></div></section></div>}
    {restoreRevision && selectedDocument && <div className="writing-version-confirm-backdrop"><section className="writing-version-confirm" role="dialog" aria-modal="true" aria-labelledby="writing-version-confirm-title"><h2 id="writing-version-confirm-title">Recuperar versión {restoreRevision.revision}</h2><p>Se actualizará <strong>{selectedDocument.name}</strong> con el contenido guardado el {formatVersionDate(restoreRevision.savedAt)}. La recuperación creará una nueva versión vigente y conservará las versiones anteriores.</p>{error && <p className="writing-version-error" role="alert">{error}</p>}<div><button type="button" className="text-button" disabled={restoreBusy} onClick={() => { setRestoreRevision(null); setError(""); }}>Cancelar</button><button type="button" className="secondary-button" disabled={restoreBusy || mode === "READ_ONLY"} onClick={() => void confirmRestoreVersion()}>{restoreBusy ? "Recuperando…" : "Confirmar recuperación"}</button></div></section></div>}
  </section>;
}

function formatVersionDate(value: string): string {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "Fecha no disponible" : new Intl.DateTimeFormat("es-MX", { dateStyle: "medium", timeStyle: "short" }).format(date);
}

function versionReasonLabel(reason: WritingDocumentVersion["reason"]): string {
  return reason === "CREATE" ? "Creación" : reason === "RESTORE" ? "Restauración" : "Guardado";
}

class HistoricalVersionFileSource implements FileSource {
  readonly kind = "personal" as const;
  readonly label = "Vertoria · versión histórica";
  readonly docId: string;
  constructor(private readonly sessionId: string, private readonly documentId: string, private readonly name: string, private readonly version: WritingDocumentVersion) { this.docId = `historical:${documentId}:${version.revision}`; }
  async list(): Promise<FileEntry[]> { return [{ id: this.docId, name: this.name, size: this.version.size, modifiedAt: Date.parse(this.version.savedAt), source: "personal" }]; }
  async open(id: string): Promise<{ bytes: ArrayBuffer; name: string; etag?: string }> {
    if (id !== this.docId) throw new ApiError("La revisión solicitada no corresponde al documento.", "DOCUMENT_VERSION_NOT_FOUND", 404);
    const opened = await api.openWritingDocumentVersion(this.sessionId, this.documentId, this.version.revision);
    return { ...opened, name: this.name };
  }
  async save(): Promise<{ id: string; etag: string }> { throw new ApiError("La previsualización histórica es de solo lectura.", "READ_ONLY", 403); }
  async rename(): Promise<void> { throw new ApiError("La previsualización histórica es de solo lectura.", "READ_ONLY", 403); }
  async delete(): Promise<void> { throw new ApiError("La previsualización histórica es de solo lectura.", "READ_ONLY", 403); }
  watchRecent(): () => void { return () => undefined; }
  async rememberLastOpened(): Promise<void> { return; }
  async lastOpened(): Promise<string | null> { return this.docId; }
}

function HistoricalVersionPreview({ sessionId, documentId, documentName, version }: { sessionId: string; documentId: string; documentName: string; version: WritingDocumentVersion }) {
  const source = useMemo(() => new HistoricalVersionFileSource(sessionId, documentId, documentName, version), [sessionId, documentId, documentName, version]);
  const [previewError, setPreviewError] = useState("");
  return <div className="writing-history-editor-frame" data-theme="dark" aria-label={`Versión histórica ${version.revision} en solo lectura`}><CasualEditor key={source.docId} fileSource={source} docId={source.docId} documentMode="viewing" autosave={false} features={{ titleBar: false, panelRail: false }} docxEditorProps={{ i18n: casualDocsEsMx }} onError={(reason) => setPreviewError(reason.message)} />{previewError && <p className="writing-version-error" role="alert">No se pudo abrir esta revisión: {previewError}</p>}</div>;
}

function findDocumentSelection(collection: WritingCollection, documentId: string): Selection {
  const node = collection.nodes.find((item) => item.documentId === documentId);
  return node ? { kind: "NODE", id: node.id } : documentId ? { kind: "ORPHAN", id: documentId } : null;
}
function nextOrder(items: { order: number }[]): number { return items.length ? Math.max(...items.map((item) => item.order)) + 1 : 0; }
function nodePath(node: EditorialNode, nodes: EditorialNode[]): string {
  const byId = new Map(nodes.map((item) => [item.id, item])); const names = [node.title]; let parent = node.parentId ? byId.get(node.parentId) : undefined;
  while (parent) { names.unshift(parent.title); parent = parent.parentId ? byId.get(parent.parentId) : undefined; }
  return names.join(" / ");
}
function canMoveUp(selection: Selection, collection: WritingCollection): boolean { return canMove(selection, collection, -1); }
function canMoveDown(selection: Selection, collection: WritingCollection): boolean { return canMove(selection, collection, 1); }
function canMove(selection: Selection, collection: WritingCollection, direction: -1 | 1): boolean {
  if (!selection || selection.kind === "ORPHAN") return false;
  if (selection.kind === "WORK") { const list = [...collection.works].sort((a, b) => a.order - b.order); return list.findIndex((item) => item.id === selection.id) + direction >= 0 && list.findIndex((item) => item.id === selection.id) + direction < list.length; }
  const node = collection.nodes.find((item) => item.id === selection.id); if (!node) return false;
  const list = collection.nodes.filter((item) => item.workId === node.workId && item.parentId === node.parentId).sort((a, b) => a.order - b.order);
  const index = list.findIndex((item) => item.id === node.id); const other = list[index + direction];
  return !node.sourceDocumentId && Boolean(other) && !other!.sourceDocumentId;
}
function buildSearchIndex(documents: WritingDocument[], collection: WritingCollection, rawQuery: string) {
  const query = rawQuery.trim().toLocaleLowerCase();
  const visibleWorks = new Set<string>(); const visibleNodes = new Set<string>(); const visibleGroups = new Set<string>(); const visibleOrphans = new Set<string>();
  const docNodeIds = new Set(collection.nodes.filter((node) => node.kind === "DOCUMENT").map((node) => node.documentId));
  if (!query) {
    for (const work of collection.works) visibleWorks.add(work.id);
    for (const node of collection.nodes) { visibleNodes.add(node.id); if (node.kind === "GROUP") visibleGroups.add(node.id); }
    for (const document of documents) if (!docNodeIds.has(document.id)) visibleOrphans.add(document.id);
    return { visibleWorks, visibleNodes, visibleGroups, visibleOrphans };
  }
  const nodeMap = new Map(collection.nodes.map((node) => [node.id, node]));
  for (const document of documents) if (!docNodeIds.has(document.id) && document.name.toLocaleLowerCase().includes(query)) visibleOrphans.add(document.id);
  for (const node of collection.nodes) {
    const document = node.documentId ? documents.find((item) => item.id === node.documentId) : undefined;
    if (node.title.toLocaleLowerCase().includes(query) || document?.name.toLocaleLowerCase().includes(query)) {
      visibleNodes.add(node.id);
      let parent = node.parentId ? nodeMap.get(node.parentId) : undefined;
      while (parent) { visibleNodes.add(parent.id); visibleGroups.add(parent.id); parent = parent.parentId ? nodeMap.get(parent.parentId) : undefined; }
    }
  }
  for (const work of collection.works) if (work.title.toLocaleLowerCase().includes(query) || collection.nodes.some((node) => node.workId === work.id && visibleNodes.has(node.id))) { visibleWorks.add(work.id); for (const node of collection.nodes.filter((item) => item.workId === work.id)) { visibleNodes.add(node.id); if (node.kind === "GROUP") visibleGroups.add(node.id); } }
  for (const node of [...collection.nodes]) if (node.kind === "GROUP" && (node.title.toLocaleLowerCase().includes(query) || [...visibleNodes].some((id) => { let cursor = nodeMap.get(id); while (cursor) { if (cursor.id === node.id) return true; cursor = cursor.parentId ? nodeMap.get(cursor.parentId) : undefined; } return false; }))) { visibleGroups.add(node.id); visibleNodes.add(node.id); }
  return { visibleWorks, visibleNodes, visibleGroups, visibleOrphans };
}

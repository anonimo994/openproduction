import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { ApiError, vertoriaApi, type Asset, type ProjectSession, type EvoLinkVideoModel, type EvoLinkVideoParameters, type EvoLinkPreflightEstimate, type EvoLinkVideoEstimate, type VideoGenerationJob, type ManualVideoShot, type RecoveredVisual, type ReferenceFileChoice, type EditorialNode, type WritingCollection } from "../api.js";
import { navigationItems, NavigationIcon } from "../Navigation.js";
import type { AdaptationHandoff } from "../AdaptationWorkspaceRoute.js";
import { demoResources, type DemoResource } from "./demo-state.js";
import { WorkspaceSeparator } from "./WorkspaceSeparator.js";
import { defaultLayouts, DIVIDER_WIDTH, LAYOUT_STORAGE_KEY, moveDivider, PANEL_MIN, panelWidths, readLayoutPreferences, resultHeightLimit, type LayoutPreferences } from "./workspace-layout.js";
import { DRAFT_SAVE_DEBOUNCE_MS, discardProductionDraft, readProductionDraft, writeProductionDraft, type DraftConfig, type ProductionDraft } from "./draft-store.js";

type Aspect = "9:16" | "16:9";
type Mode = "DEMO" | "PROJECT";
type LoadState = "IDLE" | "NO_SESSION" | "LOADING" | "READY" | "EMPTY" | "ERROR";
type Resource = { id: string; name: string; kind: string; status: string; aliases: string[]; src?: string; demo?: DemoResource; asset?: Asset; aspect?: Aspect | "1:1" };
const api = vertoriaApi;
const visualAssetTypes = new Set(["CHARACTER", "CREATURE", "ENTITY", "LOCATION", "PROP", "REFERENCE"]);
function resourceAspectRatio(width: number, height: number): string {
  if (!width || !height) return "desconocido";
  let a = width, b = height;
  while (b) [a, b] = [b, a % b];
  return `${width / a}:${height / a}`;
}

function DemoBadge({ children = "DEMO" }: { children?: string }) { return <span className="pv3-badge">{children}</span>; }
const editorialUnitLabels: Record<string, string> = { FOLDER: "Carpeta", VOLUME: "Volumen", PART: "Parte", CHAPTER: "Capítulo", SCENE: "Escena", FRAGMENT: "Fragmento", DOCUMENT: "Documento" };
function editorialOriginOptions(collection: WritingCollection | null, editorialWorkId?: string): { nodeId: string; label: string }[] {
  if (!collection || !editorialWorkId) return [];
  const works = new Map(collection.works.map(work => [work.id, work]));
  const nodes = new Map(collection.nodes.map(node => [node.id, node]));
  return collection.nodes.filter(node => !editorialWorkId || node.workId === editorialWorkId).map(node => {
    const path: string[] = [];
    let cursor: EditorialNode | undefined = node;
    const visited = new Set<string>();
    while (cursor && !visited.has(cursor.id)) { visited.add(cursor.id); path.unshift(cursor.title); cursor = cursor.parentId ? nodes.get(cursor.parentId) : undefined; }
    const work = works.get(node.workId);
    return { nodeId: node.id, label: `${work?.title ?? "Obra editorial"} · ${path.join(" / ")} (${editorialUnitLabels[node.unitType ?? (node.kind === "GROUP" ? "FOLDER" : "DOCUMENT")] ?? "Unidad"})` };
  });
}
function RecoveredFileChoiceControl({ recovered, selected, onSelect }: { recovered?: RecoveredVisual; selected: boolean; onSelect: () => void }) {
  if (!recovered || recovered.hashRelation === "MATCHES_REGISTERED_SOURCE") return null;
  const filename = recovered.path.split("/").at(-1) ?? recovered.path;
  const verifiedHash = /^[a-f0-9]{64}$/i.test(recovered.sha256 ?? "");
  return <div className="pv3-recovered-choice"><small>Alternativa del inventario · {recovered.hashRelation === "DIFFERS_FROM_REGISTERED_SOURCE" ? "hash distinto del original registrado" : "sin hash original para comparar"}<br/><code title={recovered.path}>{filename}</code> · SHA-256 {verifiedHash ? `${recovered.sha256.slice(0, 12)}…` : "no verificado"}</small><button type="button" className="pv3-secondary" aria-pressed={selected} disabled={!verifiedHash} onClick={onSelect}>{selected ? "Alternativa elegida · quitar" : verifiedHash ? "Elegir este archivo" : "Archivo sin identidad verificada"}</button></div>;
}
function Sidebar({ expanded, onToggle, mode, session, leaving, error, onProjectAction }: { expanded: boolean; onToggle: () => void; mode: Mode; session?: ProjectSession; leaving: boolean; error: string; onProjectAction: (action: "change" | "close") => void }) {
  return <aside className={`pv3-sidebar ${expanded ? "is-expanded" : ""}`} aria-label="Navegación">
    <div className="pv3-brand">{expanded && <span className="pv3-brand-copy"><strong>OPENPRODUCTION</strong><small>WORKSPACE</small></span>}</div>
    <button className="pv3-sidebar-toggle" type="button" onClick={onToggle} aria-label={expanded ? "Contraer sidebar" : "Expandir sidebar"} aria-expanded={expanded}>{expanded ? "‹ Contraer" : "›"}</button>
    <span className="pv3-nav-caption">{expanded ? "ESPACIO DE TRABAJO" : "···"}</span>
    <nav aria-label="Secciones del proyecto">{navigationItems.map((item) => <span key={item.id} className={`pv3-nav-item ${item.id === "production" ? "is-current" : ""}`} data-tooltip={item.label} title={expanded ? undefined : item.label} tabIndex={0} role="note" aria-label={`${item.label} · ${mode}`} aria-current={item.id === "production" ? "page" : undefined}><span className="pv3-nav-icon"><NavigationIcon name={item.icon}/></span>{expanded && <span className="pv3-nav-label">{item.label}</span>}</span>)}</nav>
    <details className={`pv3-project-menu ${expanded ? "is-expanded" : ""}`}>
      <summary aria-label={session ? `Proyecto activo: ${session.metadata.name}` : "Proyecto, sin sesión activa"} title={expanded ? undefined : session?.metadata.name ?? "Proyecto"}>
        <span className="pv3-project-menu-icon" aria-hidden="true">▣</span>{expanded && <span className="pv3-project-menu-copy"><strong>{session?.metadata.name ?? "Sin proyecto activo"}</strong><small>{session?.mode === "READ_ONLY" ? "SOLO LECTURA" : session ? "LECTURA Y ESCRITURA" : mode === "DEMO" ? "MODO DEMO" : "SIN SESIÓN"}</small></span>}
        {expanded && <span className="pv3-project-menu-caret" aria-hidden="true">⌄</span>}
      </summary>
      <div className="pv3-project-menu-popover" role="group" aria-label="Acciones del proyecto">
        {session && <div className="pv3-project-menu-name">Proyecto activo: <strong>{session.metadata.name}</strong></div>}
        <button type="button" disabled={leaving} onClick={() => onProjectAction("change")}>Cambiar proyecto</button>
        <button type="button" disabled={leaving || !session} onClick={() => onProjectAction("close")}>Cerrar proyecto</button>
        {error && <span className="pv3-project-menu-error" role="alert">{error}</span>}
      </div>
    </details>
  </aside>;
}

type PreviewState = "IDLE" | "LOADING" | "READY" | "MISSING" | "INTEGRITY" | "UNSUPPORTED" | "READ_ERROR" | "ERROR";
type RecoveryState = "IDLE" | "LOADING" | "READY" | "ERROR";
function previewMessage(state: PreviewState): string { return ({ LOADING: "Cargando vista previa…", MISSING: "Archivo no localizado", INTEGRITY: "No coincide con el hash registrado", UNSUPPORTED: "Formato no compatible", READ_ERROR: "Error de lectura", ERROR: "No se pudo cargar la vista previa", READY: "Vista previa disponible", IDLE: "Vista previa pendiente" })[state]; }
function usePreview(asset: Asset | undefined, sessionId: string | undefined, lazy: boolean, targetRef?: { current: HTMLSpanElement | null }) {
  const [result, setResult] = useState<{ assetId: string; url: string; state: PreviewState }>({ assetId: "", url: "", state: "IDLE" }); const [visible, setVisible] = useState(!lazy);
  useEffect(() => { if (!lazy) { setVisible(true); return; } const node = targetRef?.current; if (!node) return; if (typeof IntersectionObserver === "undefined") { setVisible(true); return; } const observer = new IntersectionObserver(entries => { if (entries.some(entry => entry.isIntersecting)) { setVisible(true); observer.disconnect(); } }); observer.observe(node); return () => observer.disconnect(); }, [asset?.assetId, lazy]);
  useEffect(() => {
    let active = true; let objectUrl = "";
    if (!asset || !sessionId) { setResult({ assetId: asset?.assetId ?? "", url: "", state: "IDLE" }); return; }
    if (!visible) { setResult({ assetId: asset.assetId, url: "", state: "IDLE" }); return; }
    setResult({ assetId: asset.assetId, url: "", state: "LOADING" });
    void api.getAssetPreviewBlob(sessionId, asset.assetId).then(blob => { objectUrl = URL.createObjectURL(blob); if (active) setResult({ assetId: asset.assetId, url: objectUrl, state: "READY" }); else URL.revokeObjectURL(objectUrl); }).catch(error => { const state: PreviewState = error instanceof ApiError && error.code === "MEDIA_NOT_FOUND" ? "MISSING" : error instanceof ApiError && error.code === "MEDIA_INTEGRITY_FAILED" ? "INTEGRITY" : error instanceof ApiError && error.code === "UNSUPPORTED_MEDIA_TYPE" ? "UNSUPPORTED" : error instanceof ApiError && error.code === "MEDIA_READ_FAILED" ? "READ_ERROR" : "ERROR"; if (active) setResult({ assetId: asset.assetId, url: "", state }); });
    return () => { active = false; if (objectUrl) URL.revokeObjectURL(objectUrl); };
  }, [asset?.assetId, sessionId, visible]);
  const isCurrent = Boolean(asset && result.assetId === asset.assetId);
  return { url: isCurrent ? result.url : "", state: isCurrent ? result.state : asset ? "LOADING" as const : "IDLE" as const, setVisible };
}

function Thumb({ item, sessionId, lazy = true }: { item: Resource; sessionId?: string; lazy?: boolean; recoveredAvailable?: boolean; recoveryState?: RecoveryState }) {
  const targetRef = useRef<HTMLSpanElement>(null);
  const preview = usePreview(item.asset, sessionId, lazy, targetRef);
  const emptyLabel = previewMessage(preview.state);
  return <span ref={targetRef} className="pv3-resource-image" title={item.asset?.originalFileNames?.join(", ") || undefined}>{item.demo ? <img src={item.demo.src} alt="" loading="lazy"/> : preview.url ? <img src={preview.url} alt="" loading="lazy"/> : <span className="pv3-thumb-placeholder" role="img" aria-label={emptyLabel} title={emptyLabel}>{emptyLabel}</span>}{item.demo ? <span className="pv3-thumb-badge">DEMO</span> : null}</span>;
}

function ResourceLibrary({ items, selectedId, onSelect, query, onQuery, kind, onKind, onOpenReferences, sessionId, state, mode, recoveredIds, recoveryState }: { items: Resource[]; selectedId: string | null; onSelect: (id: string) => void; query: string; onQuery: (value: string) => void; kind: string; onKind: (value: string) => void; onOpenReferences: () => void; sessionId?: string; state: LoadState; mode: Mode; recoveredIds: ReadonlySet<string>; recoveryState: RecoveryState }) {
  const types = [...new Set(items.map(item => item.kind).filter(Boolean))];
  let message = state === "NO_SESSION" ? "No hay proyecto abierto. El laboratorio no abrirá uno automáticamente." : state === "LOADING" ? "Cargando recursos del proyecto…" : state === "ERROR" ? "No se pudo consultar el catálogo. Reintenta la lectura." : state === "EMPTY" ? "Este proyecto no tiene recursos visuales registrados." : "Sin recursos coincidentes. Prueba otra búsqueda o filtro.";
  return <section className="pv3-panel pv3-library" aria-label="Biblioteca visual"><div className="pv3-panel-head"><div><span className="pv3-kicker">RECURSOS · {mode === "DEMO" ? "DEMO" : "PROYECTO"}</span><h2>Biblioteca visual</h2></div><button type="button" className="pv3-icon-button" title="Agregar referencias" aria-label="Abrir explorador de referencias" onClick={onOpenReferences}>＋</button></div>
    <div className="pv3-library-controls"><label className="pv3-search"><span className="sr-only">Buscar recursos visuales</span><span aria-hidden="true">⌕</span><input value={query} onChange={event => onQuery(event.target.value)} placeholder="Buscar por nombre, ID o alias"/></label><label className="pv3-filter"><span className="sr-only">Filtrar tipo de recurso</span><select value={kind} onChange={event => onKind(event.target.value)}><option value="TODOS">Todos los tipos</option>{(mode === "DEMO" ? ["PERSONAJE", "LOCACIÓN", "OBJETO", "REFERENCIA"] : types).map(type => <option key={type} value={type}>{type}</option>)}</select></label></div>
    <div className="pv3-library-scroll">{items.length ? <div className="pv3-resource-grid">{items.map(item => <button type="button" key={item.id} className={`pv3-resource ${selectedId === item.id ? "is-selected" : ""}`} aria-pressed={selectedId === item.id} aria-label={`${item.name}, ${item.id}`} onClick={() => onSelect(item.id)}><Thumb item={item} sessionId={sessionId} recoveredAvailable={recoveredIds.has(item.id)} recoveryState={recoveryState}/><strong title={item.name}>{item.name}</strong><span className="pv3-resource-meta">{item.kind || "Recurso"}{item.aspect ? ` · ${item.aspect}` : ""}</span><span className="pv3-resource-status">{item.status}</span></button>)}</div> : <div className="pv3-empty" role="status"><span>◇</span><strong>{message}</strong><p>{state === "READY" && "Ajusta los filtros o la búsqueda."}</p></div>}</div><div className="pv3-panel-foot"><span>{state === "READY" ? `${items.length} recursos visibles` : mode === "DEMO" ? `${items.length} recursos DEMO` : "Catálogo del proyecto"}</span>{mode === "DEMO" && <DemoBadge/>}</div>
  </section>;
}

function Viewer({ item, aspect, sessionId, onOpenReferences, onAspectLoaded, onDimensionsLoaded, detectedAspect, dimensions, viewMode = "FRAME", onSetViewMode, activeVideoUrl, activeJob, videoLoadError, onRetryImport, retryingJobId }: { item?: Resource; aspect: Aspect; sessionId?: string; onOpenReferences: () => void; onAspectLoaded: (aspect: string) => void; onDimensionsLoaded: (value: string) => void; detectedAspect: string; dimensions: string; viewMode?: "FRAME" | "VIDEO"; onSetViewMode?: (mode: "FRAME" | "VIDEO") => void; activeVideoUrl?: string | null; activeJob?: VideoGenerationJob | null; videoLoadError?: string; onRetryImport?: (job: VideoGenerationJob, file?: File) => void; retryingJobId?: string | null }) {
  const preview = usePreview(item?.asset, sessionId, false);
  const source = item?.demo?.src ?? preview.url;
  const resourceAspect = item?.demo?.aspect ?? item?.aspect ?? (detectedAspect || undefined);
  const stageRef = useRef<HTMLDivElement>(null);
  const controlsRef = useRef<HTMLDivElement>(null);
  const [frameSize, setFrameSize] = useState<{ width: number; height: number }>();
  useLayoutEffect(() => {
    const stage = stageRef.current;
    const controls = controlsRef.current;
    if (!stage || !controls) return;
    const measure = () => {
      const stageBounds = stage.getBoundingClientRect();
      const controlsHeight = controls.getBoundingClientRect().height;
      const styles = getComputedStyle(stage);
      const availableWidth = stageBounds.width - parseFloat(styles.paddingLeft) - parseFloat(styles.paddingRight);
      const availableHeight = stageBounds.height - parseFloat(styles.paddingTop) - parseFloat(styles.paddingBottom) - controlsHeight - 6;
      const ratio = aspect === "9:16" ? 9 / 16 : 16 / 9;
      if (availableWidth <= 0 || availableHeight <= 0) return;
      const width = Math.min(availableWidth, availableHeight * ratio);
      setFrameSize({ width, height: width / ratio });
    };
    measure();
    if (typeof ResizeObserver === "undefined") {
      window.addEventListener("resize", measure);
      return () => window.removeEventListener("resize", measure);
    }
    const observer = new ResizeObserver(measure);
    observer.observe(stage);
    observer.observe(controls);
    return () => observer.disconnect();
  }, [aspect]);
  return <section className="pv3-panel pv3-viewer" aria-label="Visor central"><div className="pv3-panel-head"><div><span className="pv3-kicker">{viewMode === "VIDEO" ? "RESULTADO · REPRODUCCIÓN" : item?.demo ? "VISTA PREVIA · DEMO" : item ? "VISTA PREVIA · PROYECTO" : "SIN SELECCIÓN"}</span><h2>{viewMode === "VIDEO" ? "Visor de video" : "Visor del shot"}</h2></div><div style={{ display: "flex", alignItems: "center", gap: "8px" }}>{(activeVideoUrl || activeJob) && onSetViewMode && <div className="pv3-view-switcher" role="group" aria-label="Modo de visualización"><button type="button" className={`pv3-view-switch-btn ${viewMode === "FRAME" ? "is-active" : ""}`} onClick={() => onSetViewMode("FRAME")}>Fotograma</button><button type="button" className={`pv3-view-switch-btn ${viewMode === "VIDEO" ? "is-active" : ""}`} onClick={() => onSetViewMode("VIDEO")}>Video MP4</button></div>}<span className="pv3-format-chip">Shot {aspect}</span></div></div>
    <div ref={stageRef} className={`pv3-viewer-stage ${aspect === "9:16" ? "is-portrait" : "is-landscape"}`} data-shot-aspect={aspect} data-resource-aspect={resourceAspect ?? "unknown"} data-preview-state={preview.state}>
      <div className="pv3-player" style={frameSize ? { width: frameSize.width } : undefined}>
        <div className={`pv3-media-frame ${aspect === "9:16" ? "frame-portrait" : "frame-landscape"}`} style={frameSize ? { width: frameSize.width, height: frameSize.height } : undefined}>
          {viewMode === "VIDEO" ? (
            activeVideoUrl ? (
              <video key={activeVideoUrl} src={activeVideoUrl} controls autoPlay loop playsInline className="pv3-video-element" style={{ width: "100%", height: "100%", objectFit: "contain" }} />
            ) : videoLoadError ? (
              <div className="pv3-viewer-empty" role="alert"><strong>Error de video</strong><p>{videoLoadError}</p></div>
            ) : activeJob?.status === "COMPLETED_PENDING_IMPORT" ? (
              <div className="pv3-viewer-empty pv3-viewer-pending-import" role="status">
                <span>📦</span>
                <strong>Completado en EvoLink — Pendiente de importar</strong>
                <p style={{ maxWidth: 360, margin: "8px auto" }}>{activeJob.error || "El MP4 se generó con éxito pero aún no ha sido descargado e integrado en la working copy."}</p>
                <div style={{ display: "flex", gap: "8px", marginTop: "12px", justifyContent: "center", flexWrap: "wrap" }}>
                  <button
                    type="button"
                    className="pv3-primary-small"
                    disabled={retryingJobId === activeJob.jobId}
                    onClick={() => onRetryImport?.(activeJob)}
                  >
                    {retryingJobId === activeJob.jobId ? "Importando MP4…" : "Reintentar importación"}
                  </button>
                  <label className="pv3-secondary" style={{ cursor: "pointer", display: "inline-flex", alignItems: "center", padding: "6px 12px", borderRadius: "4px" }}>
                    <span>Cargar archivo descargado</span>
                    <input
                      type="file"
                      accept="video/mp4"
                      style={{ display: "none" }}
                      disabled={retryingJobId === activeJob.jobId}
                      onChange={e => {
                        const file = e.target.files?.[0];
                        if (file) onRetryImport?.(activeJob, file);
                      }}
                    />
                  </label>
                </div>
              </div>
            ) : activeJob ? (
              <div className="pv3-viewer-empty" role="status">
                <span>⏳</span>
                <strong>Job: {activeJob.status}</strong>
                <p>{activeJob.status === "RUNNING" || activeJob.status === "QUEUED" ? "Generando video en EvoLink…" : "Recuperando resultado MP4…"}</p>
              </div>
            ) : (
              <div className="pv3-viewer-empty"><span>▶</span><strong>Sin video seleccionado</strong><p>Elige un resultado en Shots y resultados o genera una simulación.</p></div>
            )
          ) : item ? source ? <img src={source} alt={`${item.name} · recurso completo`} onLoad={event => { const image = event.currentTarget; onAspectLoaded(resourceAspectRatio(image.naturalWidth, image.naturalHeight)); onDimensionsLoaded(`${image.naturalWidth} × ${image.naturalHeight} px`); }}/> : <div className="pv3-viewer-empty" role="status"><strong>{previewMessage(preview.state)}</strong><p>El recurso y su archivo original no se modifican.</p></div> : <div className="pv3-viewer-empty"><span>▧</span><strong>Selecciona un fotograma</strong><p>Elige un recurso de la biblioteca para previsualizarlo aquí.</p></div>}
        </div>
        <div ref={controlsRef} className="pv3-player-controls"><span>Shot {aspect}<small>{viewMode === "VIDEO" ? activeJob ? `Job ${activeJob.jobId.slice(0, 8)}` : "Modo video" : `Recurso ${item ? resourceAspect ?? "leyendo formato" : "sin selección"}`}</small></span>{viewMode === "FRAME" && <button type="button" className="pv3-secondary" onClick={onOpenReferences}>＋ Referencias</button>}</div>
      </div>
    </div><div className="pv3-viewer-foot"><div>{viewMode === "VIDEO" && activeJob ? <><strong title={`Job ${activeJob.jobId}`}>Video MP4 · {activeJob.modelId} · {activeJob.status}</strong><small>{activeJob.executionKind === "SIMULATION" ? "Simulación local verificada (sin costo)" : "Generación de proveedor"} · Job {activeJob.jobId.slice(0, 8)}</small></> : <><strong title={item?.name}>{item?.name ?? "Sin fotograma seleccionado"}</strong><small>{item ? `Shot ${aspect} · Recurso ${resourceAspect ?? "formato por leer"}${dimensions ? ` · ${dimensions}` : ""} · ${item.id} · ${item.status}` : "El visor está listo"}</small></>}</div></div>
  </section>;
}

function ShotInspector({ item, references, onRemoveReference, onOpenReferences, aspect, onAspect, prompt, onPrompt, mode, sessionId, models, jobs, onEstimate, onConfigChange, config, onConfig, assetAvailability, recoveredFiles, fileChoices, onChooseRecoveredFile, estimate, realEstimate, estimateError, estimating, onSaveShot, savingShot, saveShotMessage, saveShotError, sessionMode, loadedShotId, narrativeOriginEnabled, narrativeOriginWorkLinked, narrativeOriginOptions, narrativeOriginNodeId, onNarrativeOriginNodeId, narrativeOriginLoading, narrativeOriginError, onOpenGenerateModal, generatingVideo, generateVideoError, onOpenRealGenerateModal, submittingRealJob, realJobError }: {
  item?: Resource; references: Resource[]; onRemoveReference: (id: string) => void; onOpenReferences: () => void; aspect: Aspect; onAspect: (value: Aspect) => void; prompt: string; onPrompt: (value: string) => void; mode: Mode; sessionId?: string;
  models: EvoLinkVideoModel[]; jobs: VideoGenerationJob[]; onEstimate: (model: EvoLinkVideoModel, parameters: EvoLinkVideoParameters, files: ReferenceFileChoice[]) => void; onConfigChange: () => void; config: DraftConfig | null; onConfig: (value: DraftConfig) => void;
  assetAvailability: Record<string, string>; recoveredFiles: ReadonlyMap<string, RecoveredVisual>; fileChoices: Record<string, ReferenceFileChoice>; onChooseRecoveredFile: (assetId: string) => void; estimate?: EvoLinkPreflightEstimate; realEstimate?: EvoLinkVideoEstimate; estimateError: string; estimating: boolean;
  onSaveShot?: () => void; savingShot?: boolean; saveShotMessage?: string; saveShotError?: string; sessionMode?: "READ_ONLY" | "READ_WRITE"; loadedShotId?: string | null;
  narrativeOriginEnabled?: boolean; narrativeOriginWorkLinked?: boolean; narrativeOriginOptions?: { nodeId: string; label: string }[]; narrativeOriginNodeId?: string; onNarrativeOriginNodeId?: (value: string) => void; narrativeOriginLoading?: boolean; narrativeOriginError?: string;
  onOpenGenerateModal?: () => void; generatingVideo?: boolean; generateVideoError?: string;
  onOpenRealGenerateModal?: () => void; submittingRealJob?: boolean; realJobError?: string;
}) {
  const eligible = (resource?: Resource) => { if (!resource || assetAvailability[resource.id] !== "READY") return false; const recovered = recoveredFiles.get(resource.id); return !recovered || recovered.hashRelation === "MATCHES_REGISTERED_SOURCE" || fileChoices[resource.id]?.path === recovered.path && fileChoices[resource.id]?.sha256 === recovered.sha256; };
  const availableModels = models.filter(model => model.submitReady && (model.mode === "TEXT_TO_VIDEO" || model.mode === "IMAGE_TO_VIDEO" || model.mode === "REFERENCE_TO_VIDEO"));
  const model = availableModels.find(entry => entry.id === config?.modelId) ?? availableModels[0];
  const duration = config && config.modelId === model?.id ? config.duration : model?.duration.values?.[0] ?? model?.duration.min ?? 4;
  const quality = config && config.modelId === model?.id ? config.quality : model?.resolutions[0] ?? "";
  const audio = config && config.modelId === model?.id ? config.generateAudio : model?.generationAudioParameter === "generate_audio";
  const updateConfig = (partial: Partial<DraftConfig>) => { if (model) onConfig({ providerId: "evolink", modelId: model.id, duration, quality, aspectRatio: aspect, generateAudio: audio, ...partial }); };
  const compatibleAspects = model?.aspectRatios.filter(value => value === aspect) ?? [];
  const validAspect = compatibleAspects.includes(aspect);
  const requiredAssets = [item, ...references].filter((resource): resource is Resource => Boolean(resource));
  const allFilesReady = requiredAssets.length > 0 && requiredAssets.every(eligible);
  const modelSupportsAudio = model?.capabilities.nativeAudio === "VERIFIED" && model.generationAudioParameter === "generate_audio";
  const canEstimate = mode === "PROJECT" && Boolean(sessionId && model && prompt.trim() && quality && validAspect && allFilesReady && model.duration.min <= duration && model.duration.max >= duration && (!model.duration.values || model.duration.values.includes(duration)) && (!audio || modelSupportsAudio));
  const canSaveShot = mode === "PROJECT" && Boolean(sessionId && item && prompt.trim() && allFilesReady && validAspect);
  const quote = () => { if (model && canEstimate) onEstimate(model, { duration, quality, aspectRatio: aspect, generateAudio: audio }, requiredAssets.flatMap(resource => fileChoices[resource.id] ? [fileChoices[resource.id]!] : [])); };

  const isRealQuoteExpired = realEstimate ? Date.now() > new Date(realEstimate.freshUntil).getTime() : false;
  const canGenerateSim = mode === "PROJECT" && sessionMode === "READ_WRITE" && Boolean(loadedShotId) && Boolean(estimate) && !generatingVideo && !submittingRealJob;
  const simGenerateDisabledReason = (() => {
    if (mode === "DEMO") return "El modo DEMO no ejecuta generaciones";
    if (sessionMode === "READ_ONLY") return "Proyecto en solo lectura: generación deshabilitada";
    if (!loadedShotId) return "Guarda el shot antes de generar";
    if (!estimate) return "Consulta la estimación (preflight) antes de generar";
    if (generatingVideo) return "Generando simulación…";
    return "Generar video con simulación local controlada";
  })();

  const canGenerateReal = mode === "PROJECT" &&
    sessionMode === "READ_WRITE" &&
    Boolean(loadedShotId) &&
    Boolean(model) &&
    validAspect &&
    allFilesReady &&
    Boolean(prompt.trim()) &&
    Boolean(quality) &&
    Boolean(realEstimate) &&
    !isRealQuoteExpired &&
    !submittingRealJob &&
    !generatingVideo;

  const realGenerateDisabledReason = (() => {
    if (mode === "DEMO") return "El modo DEMO no ejecuta generaciones reales";
    if (sessionMode === "READ_ONLY") return "Proyecto en solo lectura: generación deshabilitada";
    if (!loadedShotId) return "Guarda el shot antes de generar con EvoLink";
    if (!allFilesReady || requiredAssets.length === 0) return "Confirma que todos los archivos estén disponibles y verificables";
    if (!model || !validAspect) return "Selecciona un modelo compatible con el formato actual";
    if (!prompt.trim() || !quality) return "Completa el prompt y la resolución";
    if (!realEstimate) return "Cotiza formalmente el shot guardado antes de generar con EvoLink";
    if (isRealQuoteExpired) return "Cotización vencida. Consulta una nueva estimación antes de generar";
    if (submittingRealJob) return "Enviando generación a EvoLink…";
    return "Generar video real en EvoLink (requiere confirmación de costo)";
  })();

  return <section className="pv3-panel pv3-inspector" aria-label="Inspector del shot"><div className="pv3-panel-head"><div><span className="pv3-kicker">CONFIGURACIÓN · {mode === "DEMO" ? "DEMO" : "PROYECTO"}</span><h2>Inspector del shot</h2></div><DemoBadge>{mode === "DEMO" ? "DEMO" : "PREFLIGHT"}</DemoBadge></div>
    <div className="pv3-inspector-scroll"><div className="pv3-field-block"><h3>{model?.mode === "IMAGE_TO_VIDEO" ? "Fotograma inicial (inicio del video)" : "Fotograma inicial"}</h3>{item ? <><div className="pv3-selected-frame"><Thumb item={item} sessionId={sessionId} lazy={false}/><span><strong>{item.name}</strong><small>{item.id} · {item.status} · {assetAvailability[item.id] === "READY" ? "archivo disponible y verificable" : assetAvailability[item.id] ?? "comprobando archivo"}</small></span></div><RecoveredFileChoiceControl recovered={recoveredFiles.get(item.id)} selected={Boolean(fileChoices[item.id])} onSelect={() => onChooseRecoveredFile(item.id)}/></> : <div className="pv3-inline-empty">Selecciona un fotograma en la biblioteca.</div>}</div>
      <div className="pv3-field-block"><div className="pv3-field-heading"><h3>{model?.mode === "IMAGE_TO_VIDEO" ? "Fotograma final (opcional)" : model?.mode === "REFERENCE_TO_VIDEO" ? "Referencias de estilo o identidad" : "Referencias adicionales"}</h3><span>{references.length} · {model?.mode === "IMAGE_TO_VIDEO" ? "máx 1" : "temporales"}</span></div>{references.length ? <div className="pv3-ref-chips">{references.map((ref) => <div className="pv3-ref-entry" key={ref.id}><div className="pv3-ref-chip"><Thumb item={ref} sessionId={sessionId} lazy={false}/><span title={`${ref.name} · ${ref.status} · ${assetAvailability[ref.id] ?? "comprobando"}`}>{model?.mode === "IMAGE_TO_VIDEO" ? `Fin: ${ref.name}` : ref.name} · {ref.status}</span><button type="button" aria-label={`Quitar referencia ${ref.name}`} onClick={() => onRemoveReference(ref.id)}>×</button></div><RecoveredFileChoiceControl recovered={recoveredFiles.get(ref.id)} selected={Boolean(fileChoices[ref.id])} onSelect={() => onChooseRecoveredFile(ref.id)}/></div>)}</div> : <p className="pv3-hint">{model?.mode === "IMAGE_TO_VIDEO" ? "Sin fotograma final (generación libre a partir del fotograma inicial)." : "Sin referencias adicionales seleccionadas."}</p>}{model?.mode === "IMAGE_TO_VIDEO" && <p className="pv3-hint" style={{ fontSize: "11px", marginTop: "4px" }}>⚠️ En modelos Image-to-Video (I2V), la segunda imagen define el fotograma final del clip (interpolación de inicio a fin). No uses hojas de personajes aquí. Para conservar identidad de personajes se requieren modelos Reference-to-Video (R2V).</p>}<button type="button" className="pv3-dashed" onClick={onOpenReferences}>{references.length ? "Gestionar referencias" : "＋ Agregar referencias"}</button></div>
      {mode === "DEMO" ? <><div className="pv3-field-block"><label className="pv3-field">Modelo<select disabled value="DEMO"><option>Controles ilustrativos · DEMO</option></select></label><p className="pv3-hint">Este modo no consulta servicios ni precios reales.</p></div><div className="pv3-field-block"><label className="pv3-field">Prompt de movimiento<textarea value={prompt} onChange={event => onPrompt(event.target.value)} placeholder="Describe movimiento, cámara y atmósfera…" rows={3}/></label></div></> : <>
        <div className="pv3-field-block"><label className="pv3-field">Proveedor<select disabled value="evolink"><option value="evolink">EvoLink · catálogo verificado</option></select></label><label className="pv3-field">Modelo<select value={model?.id ?? ""} onChange={event => { onConfigChange(); const next = availableModels.find(entry => entry.id === event.target.value); if (next) onConfig({ providerId: "evolink", modelId: next.id, duration: next.duration.values?.[0] ?? next.duration.min, quality: next.resolutions[0] ?? "", aspectRatio: aspect, generateAudio: next.generationAudioParameter === "generate_audio" }); }} disabled={!availableModels.length}>{availableModels.map(entry => <option key={entry.id} value={entry.id}>{entry.name}</option>)}</select></label>{model && <p className="pv3-hint">{model.mode.replaceAll("_", " ")} · imágenes {model.maxImages} · video {model.maxVideos} · audio ref. {model.maxAudios}{model.note ? ` · ${model.note}` : ""}</p>}</div>
        <div className="pv3-field-block"><label className="pv3-field">Prompt de movimiento<textarea value={prompt} onChange={event => { onConfigChange(); onPrompt(event.target.value); }} placeholder="Describe movimiento, cámara y atmósfera…" rows={3} maxLength={5000}/></label><small className="pv3-count">{prompt.length}/5000{loadedShotId ? ` · shot ${loadedShotId.slice(0, 8)}` : " · borrador"}</small></div>
        <div className="pv3-inspector-params"><label className="pv3-field">Duración<select value={duration} disabled={!model} onChange={event => { onConfigChange(); updateConfig({ duration: Number(event.target.value) }); }}>{(model ? model.duration.values ?? Array.from({ length: model.duration.max - model.duration.min + 1 }, (_, index) => model.duration.min + index) : []).map(value => <option key={value} value={value}>{value} s</option>)}</select></label><label className="pv3-field">Resolución<select value={quality} disabled={!model} onChange={event => { onConfigChange(); updateConfig({ quality: event.target.value }); }}>{model?.resolutions.map(value => <option key={value}>{value}</option>)}</select></label><label className="pv3-field">Formato<select value={aspect} onChange={event => { onConfigChange(); onAspect(event.target.value as Aspect); updateConfig({ aspectRatio: event.target.value as Aspect }); }}><option value="9:16">9:16</option><option value="16:9">16:9</option></select></label></div>
        {model && !validAspect && <p className="pv3-inline-error">{model.name} no admite {aspect}. Opciones compatibles: {model.aspectRatios.join(", ")}.</p>}
        <label className="pv3-audio"><input type="checkbox" checked={audio} disabled={!modelSupportsAudio} onChange={event => { onConfigChange(); updateConfig({ generateAudio: event.target.checked }); }}/> Audio nativo {modelSupportsAudio ? "disponible" : "no verificado para este modelo"}</label>
        {!allFilesReady && requiredAssets.length > 0 && <p className="pv3-inline-error">Confirma que cada archivo esté disponible y verificable. Si la alternativa del inventario tiene un hash distinto, elige explícitamente ese archivo para continuar.</p>}
        <div className="pv3-field-block pv3-preflight-summary"><strong>Resumen temporal del preflight</strong><p>{item?.name ?? "Sin fotograma"} · {references.length} referencias · {model?.name ?? "Sin modelo"}</p><p>{aspect} · {duration}s · {quality || "sin resolución"} · Audio {audio ? "sí" : "no"}</p><p>{prompt.trim() ? prompt : "Prompt pendiente"}</p></div>
        {realEstimate ? (
          <div className="pv3-cost">
            <strong>Cotización formal EvoLink</strong>
            <span>USD ${realEstimate.estimatedCostUsd.toFixed(4)}</span>
            <small>
              {realEstimate.pricingVersion} · ID: <code>{realEstimate.estimateId.slice(0, 8)}</code> · válida hasta {new Date(realEstimate.freshUntil).toLocaleString("es-MX")}.
              {isRealQuoteExpired ? " (COTIZACIÓN VENCIDA)" : ""}
            </small>
          </div>
        ) : estimate ? (
          <div className="pv3-cost">
            <strong>Estimación pública</strong>
            <span>USD ${estimate.estimatedCostUsd.toFixed(4)}</span>
            <small>
              {estimate.pricingVersion} · válida hasta {new Date(estimate.freshUntil).toLocaleString("es-MX")}.
              {Date.now() > new Date(estimate.freshUntil).getTime() ? " (COTIZACIÓN VENCIDA)" : ""}
              {loadedShotId ? "" : " (Borrador sin guardar: cotiza tras guardar el shot para autorización formal)"}
            </small>
          </div>
        ) : null}
        {estimateError && <p className="pv3-inline-error" role="alert">Cotización no disponible: {estimateError}</p>}
        <div className="pv3-field-block"><strong>Jobs existentes · lectura</strong>{jobs.length ? jobs.slice(0, 5).map(job => <p className="pv3-hint" key={job.jobId}>{job.status} · {job.modelId} · {job.createdAt}</p>) : <p className="pv3-hint">Sin jobs registrados.</p>}</div>
      </>}
      {mode === "DEMO" && <label className="pv3-field">Formato del shot<select value={aspect} onChange={event => onAspect(event.target.value as Aspect)}><option value="9:16">9:16 · vertical</option><option value="16:9">16:9 · horizontal</option></select></label>}
      {narrativeOriginEnabled && <div className="pv3-field-block"><label className="pv3-field">Origen narrativo<select aria-label="Origen narrativo" value={narrativeOriginNodeId ?? ""} disabled={mode !== "PROJECT" || sessionMode === "READ_ONLY" || savingShot || narrativeOriginLoading || !narrativeOriginWorkLinked || Boolean(narrativeOriginError)} onChange={event => onNarrativeOriginNodeId?.(event.target.value)}><option value="">Sin asignar</option>{(narrativeOriginOptions ?? []).map(option => <option key={option.nodeId} value={option.nodeId}>{option.label}</option>)}</select></label>{narrativeOriginLoading && <p className="pv3-hint" role="status">Consultando unidades editoriales…</p>}{narrativeOriginError && <p className="pv3-inline-error" role="alert">No se pudo consultar el origen narrativo: {narrativeOriginError}</p>}{!narrativeOriginLoading && !narrativeOriginError && !narrativeOriginWorkLinked && <p className="pv3-hint">Vincula primero una obra editorial desde Adaptación. El origen del shot sigue siendo opcional.</p>}{!narrativeOriginLoading && !narrativeOriginError && narrativeOriginWorkLinked && !(narrativeOriginOptions?.length) && <p className="pv3-hint">La obra editorial vinculada no tiene unidades narrativas. Puedes dejar el origen sin asignar.</p>}<p className="pv3-hint">Opcional. Se guarda el vínculo al nodo seleccionado; no se copia contenido del documento.</p></div>}
      <div className="pv3-cost"><strong>{mode === "DEMO" ? "Costo" : "Preflight"}</strong><span>{mode === "DEMO" ? "Sin cotización · DEMO" : realEstimate ? "Cotización formal disponible" : estimate ? "Cotización pública disponible" : "Sin cotizar"}</span><small>{mode === "DEMO" ? "No se solicitará generación ni se consumirán créditos." : "Solo lectura · no crea shot, job, carga ni envío facturable hasta confirmación expresa."}</small></div>
    </div><div className="pv3-action-bar">
      {mode === "PROJECT" && (
        <div className="pv3-save-shot-box">
          <button type="button" className="pv3-save-shot-btn" disabled={savingShot || sessionMode === "READ_ONLY" || !canSaveShot} title={sessionMode === "READ_ONLY" ? "Proyecto en solo lectura: no se puede guardar formalmente" : !canSaveShot ? "Selecciona un fotograma, escribe un prompt y verifica los archivos" : undefined} onClick={onSaveShot}>
            {savingShot ? "Guardando shot en el proyecto…" : "Guardar shot"}
          </button>
          {sessionMode === "READ_ONLY" && <small className="pv3-readonly-note">Modo solo lectura: para guardar formalmente se requiere Lectura y escritura. El borrador local permanece activo.</small>}
          {saveShotMessage && <p className="pv3-inline-success" role="status">{saveShotMessage}</p>}
          {saveShotError && <p className="pv3-inline-error" role="alert">{saveShotError}</p>}
        </div>
      )}
      <button type="button" disabled={mode === "DEMO" || estimating || !canEstimate} title={mode === "DEMO" ? "El modo DEMO no consulta la cotización" : !canEstimate ? "Completa los campos y elige archivos disponibles, verificables y compatibles" : undefined} onClick={quote}>{estimating ? "Consultando precio público…" : "Consultar estimación · preflight"}</button>
      <button type="button" className="pv3-generate-btn pv3-generate-sim-btn" disabled={!canGenerateSim} title={simGenerateDisabledReason} onClick={onOpenGenerateModal}>{generatingVideo ? "Generando (simulación)…" : "Generar con simulación"}</button>
      <button type="button" className="pv3-generate-btn pv3-generate-real-btn" disabled={!canGenerateReal} title={realGenerateDisabledReason} onClick={onOpenRealGenerateModal}>{submittingRealJob ? "Enviando a EvoLink…" : "Generar video con EvoLink"}</button>
      {realJobError && <p className="pv3-inline-error" role="alert">{realJobError}</p>}
      {generateVideoError && <p className="pv3-inline-error" role="alert">{generateVideoError}</p>}
      <p>{mode === "DEMO" ? "Acción local; sin llamadas a servicios ni generación." : "Cotizar no crea un shot o job, no confirma gasto y no genera."}</p>
    </div>
  </section>;
}

function ConfirmGenerationModal({
  shotName,
  shotId,
  modelName,
  modelId,
  aspectRatio,
  duration,
  quality,
  audio,
  estimate,
  onConfirm,
  onCancel,
  generating,
}: {
  shotName: string;
  shotId: string;
  modelName: string;
  modelId: string;
  aspectRatio: string;
  duration: number;
  quality: string;
  audio: boolean;
  estimate?: EvoLinkPreflightEstimate;
  onConfirm: () => void;
  onCancel: () => void;
  generating: boolean;
}) {
  const isExpired = estimate ? Date.now() > new Date(estimate.freshUntil).getTime() : false;
  return (
    <div className="pv3-explorer-backdrop" onMouseDown={e => { if (e.target === e.currentTarget && !generating) onCancel(); }}>
      <section className="pv3-explorer" role="dialog" aria-modal="true" aria-labelledby="pv3-gen-title">
        <div className="pv3-panel-head">
          <div>
            <span className="pv3-kicker">CONFIRMACIÓN DE GENERACIÓN</span>
            <h2 id="pv3-gen-title">Generar video (simulación)</h2>
          </div>
          <button type="button" className="pv3-icon-button" aria-label="Cerrar confirmación" disabled={generating} onClick={onCancel}>×</button>
        </div>
        <div className="pv3-gen-modal-body">
          <p>Revisa la configuración y el costo antes de confirmar la generación del shot.</p>
          <div className="pv3-gen-summary-table">
            <div className="pv3-gen-row"><span>Shot guardado:</span><strong>{shotName} (<code>{shotId.slice(0, 8)}</code>)</strong></div>
            <div className="pv3-gen-row"><span>Modelo:</span><strong>{modelName} (<code>{modelId}</code>)</strong></div>
            <div className="pv3-gen-row"><span>Proveedor:</span><strong>EvoLink (Adapter local)</strong></div>
            <div className="pv3-gen-row"><span>Formato y duración:</span><strong>{aspectRatio} · {duration}s</strong></div>
            <div className="pv3-gen-row"><span>Resolución:</span><strong>{quality || "Estándar"}</strong></div>
            <div className="pv3-gen-row"><span>Audio nativo:</span><strong>{audio ? "Habilitado" : "Deshabilitado"}</strong></div>
            <div className="pv3-gen-row">
              <span>Cotización preflight:</span>
              <strong>
                {estimate ? `USD $${estimate.estimatedCostUsd.toFixed(4)}${isExpired ? " (COTIZACIÓN VENCIDA)" : ""}` : "Sin cotización previa"}
              </strong>
            </div>
          </div>
          <div className="pv3-gen-warning-box">
            <strong>MODO DE PRUEBA CONTROLADO (HITO 1.4A):</strong>
            <p>Esta generación es <strong>SIMULADA</strong> utilizando un MP4 de fixture local. <strong>NO</strong> se enviará ninguna petición de cobro a EvoLink y <strong>NO</strong> se consumirán créditos del proveedor (Costo real: USD $0.00).</p>
          </div>
        </div>
        <div className="pv3-explorer-foot">
          <button type="button" className="pv3-secondary" disabled={generating} onClick={onCancel}>Cancelar</button>
          <button type="button" className="pv3-primary-small pv3-confirm-gen-btn" disabled={generating} onClick={onConfirm}>
            {generating ? "Generando video simulado…" : "Confirmar generación (simulación)"}
          </button>
        </div>
      </section>
    </div>
  );
}

function ConfirmRealGenerationModal({
  shotName,
  shotId,
  modelName,
  modelId,
  initialFrameName,
  initialFrameId,
  references,
  aspectRatio,
  duration,
  quality,
  audio,
  estimate,
  onConfirm,
  onCancel,
  submitting,
}: {
  shotName: string;
  shotId: string;
  modelName: string;
  modelId: string;
  initialFrameName: string;
  initialFrameId: string;
  references: { id: string; name: string }[];
  aspectRatio: string;
  duration: number;
  quality: string;
  audio: boolean;
  estimate: EvoLinkVideoEstimate;
  onConfirm: () => void;
  onCancel: () => void;
  submitting: boolean;
}) {
  const isExpired = Date.now() > new Date(estimate.freshUntil).getTime();
  return (
    <div className="pv3-explorer-backdrop" onMouseDown={e => { if (e.target === e.currentTarget && !submitting) onCancel(); }}>
      <section className="pv3-explorer" role="dialog" aria-modal="true" aria-labelledby="pv3-real-gen-title">
        <div className="pv3-panel-head">
          <div>
            <span className="pv3-kicker">AUTORIZACIÓN DE GASTO · EVOLINK</span>
            <h2 id="pv3-real-gen-title">Confirmar generación real con EvoLink</h2>
          </div>
          <button type="button" className="pv3-icon-button" aria-label="Cerrar confirmación" disabled={submitting} onClick={onCancel}>×</button>
        </div>
        <div className="pv3-gen-modal-body">
          <p>Revisa la configuración completa y el costo antes de autorizar el envío de este shot al proveedor externo.</p>
          <div className="pv3-gen-summary-table">
            <div className="pv3-gen-row"><span>Shot guardado:</span><strong>{shotName} (<code>{shotId.slice(0, 8)}</code>)</strong></div>
            <div className="pv3-gen-row"><span>Proveedor:</span><strong>EvoLink (Generación real en la nube)</strong></div>
            <div className="pv3-gen-row"><span>Modelo:</span><strong>{modelName} (<code>{modelId}</code>)</strong></div>
            <div className="pv3-gen-row"><span>Fotograma inicial:</span><strong>{initialFrameName} (<code>{initialFrameId}</code>)</strong></div>
            {modelId.includes("image-to-video") ? (
              <div className="pv3-gen-row"><span>Fotograma final:</span><strong>{references[0] ? `${references[0].name} (${references[0].id})` : "Ninguno (generación libre desde fotograma inicial)"}</strong></div>
            ) : (
              <div className="pv3-gen-row"><span>Referencias de estilo / identidad:</span><strong>{references.length > 0 ? references.map(r => r.name).join(", ") : "Sin referencias adicionales"}</strong></div>
            )}
            <div className="pv3-gen-row"><span>Formato y duración:</span><strong>{aspectRatio} · {duration}s</strong></div>
            <div className="pv3-gen-row"><span>Resolución:</span><strong>{quality || "Estándar"}</strong></div>
            <div className="pv3-gen-row"><span>Audio nativo:</span><strong>{audio ? "Habilitado" : "Deshabilitado"}</strong></div>
            <div className="pv3-gen-row">
              <span>Costo cotizado:</span>
              <strong>USD ${estimate.estimatedCostUsd.toFixed(4)}</strong>
            </div>
            <div className="pv3-gen-row">
              <span>ID de cotización:</span>
              <strong><code>{estimate.estimateId.slice(0, 16)}…</code></strong>
            </div>
            <div className="pv3-gen-row">
              <span>Vigencia de cotización:</span>
              <strong style={{ color: isExpired ? "#f0b6ae" : undefined }}>
                {new Date(estimate.freshUntil).toLocaleString("es-MX")}{isExpired ? " · VENCIDA" : ""}
              </strong>
            </div>
          </div>

          <div className="pv3-gen-warning-box pv3-real-warning-box">
            <strong>AVISO DE OPERACIÓN FACTURABLE:</strong>
            <p>
              Esta acción enviará una orden de render <strong>REAL</strong> a EvoLink y <strong>CONSUMIRÁ CRÉDITOS O CARGOS FACTURABLES</strong> de tu cuenta según la cotización vigente.
              No se realizarán reintentos automáticos si la llamada falla.
            </p>
          </div>

          {isExpired && (
            <p className="pv3-inline-error" role="alert" style={{ marginTop: 8 }}>
              La cotización ha vencido. Cancela este diálogo y consulta una nueva estimación antes de confirmar el gasto.
            </p>
          )}
        </div>
        <div className="pv3-explorer-foot">
          <button type="button" className="pv3-secondary" disabled={submitting} onClick={onCancel}>
            Cancelar
          </button>
          <button
            type="button"
            className="pv3-primary-small pv3-confirm-real-btn"
            disabled={submitting || isExpired}
            onClick={onConfirm}
          >
            {submitting ? "Enviando a EvoLink…" : "Confirmar y generar"}
          </button>
        </div>
      </section>
    </div>
  );
}

function ReferenceExplorer({ items, selectedId, references, onToggle, onReplace, onClose, sessionId, mode, model, recoveredFiles }: { items: Resource[]; selectedId: string | null; references: string[]; onToggle: (id: string) => void; onReplace: (oldId: string, newId: string) => void; onClose: () => void; sessionId?: string; mode: Mode; model?: EvoLinkVideoModel; recoveredFiles: ReadonlyMap<string, RecoveredVisual> }) {
  const [query, setQuery] = useState("");
  const [replacementTarget, setReplacementTarget] = useState<string | null>(null);
  useEffect(() => { const handler = (event: KeyboardEvent) => { if (event.key === "Escape") onClose(); }; window.addEventListener("keydown", handler); return () => window.removeEventListener("keydown", handler); }, [onClose]);
  const normalizedQuery = query.trim().toLocaleLowerCase("es");
  const visibleItems = items.filter(item => item.id !== selectedId && `${item.id} ${item.name} ${item.aliases.join(" ")} ${item.asset?.originalFileNames?.join(" ") ?? ""}`.toLocaleLowerCase("es").includes(normalizedQuery));
  const isI2V = model?.mode === "IMAGE_TO_VIDEO";
  const referenceLimit = Math.max(0, (model?.maxImages ?? 0) - (selectedId ? 1 : 0));
  const canAddReference = mode === "DEMO" || Boolean(model && model.mode !== "TEXT_TO_VIDEO" && references.length < referenceLimit);
  const canReplaceReference = mode === "DEMO" || Boolean(model && model.mode !== "TEXT_TO_VIDEO");
  const replacementName = items.find(item => item.id === replacementTarget)?.name;
  return <div className="pv3-explorer-backdrop" onMouseDown={event => { if (event.target === event.currentTarget) onClose(); }}><section className="pv3-explorer" role="dialog" aria-modal="true" aria-label="Explorador de referencias"><div className="pv3-panel-head"><div><span className="pv3-kicker">SELECCIÓN CONTEXTUAL · {mode}</span><h2>{isI2V ? "Fotograma final opcional (I2V)" : "Gestionar referencias"}</h2></div><button type="button" className="pv3-icon-button" aria-label="Cerrar explorador" onClick={onClose}>×</button></div><label className="pv3-search pv3-reference-search"><span className="sr-only">Buscar referencias por nombre, ID, alias o archivo</span><input value={query} onChange={event => setQuery(event.target.value)} placeholder="Buscar referencias…"/></label><p>{replacementTarget ? `Elige una referencia para sustituir ${replacementName ?? "la selección"}; las demás se conservarán.` : mode === "DEMO" ? "Selección ilustrativa local; no se guarda ni consulta el proyecto." : !model ? "Selecciona un modelo compatible para agregar referencias; las elegidas se pueden quitar." : isI2V ? `Modo Image-to-Video: la segunda imagen es el fotograma final del clip (${references.length}/1). No selecciones hojas de personajes aquí.` : canAddReference ? `Límite del modelo: ${references.length} de ${referenceLimit} referencias adicionales. Puedes quitar o agregar selecciones.` : `Límite del modelo alcanzado (${references.length}/${referenceLimit}). Puedes quitar una selección o elegir “Sustituir” para cambiarla.`}</p><div className="pv3-explorer-grid">{visibleItems.map(item => { const recovered = recoveredFiles.get(item.id); const compatibleImage = Boolean(item.asset?.originalFileNames?.length || (item.asset?.previewPath ?? item.asset?.localPath ?? "").match(/\.(png|jpe?g|webp|gif)$/i) || recovered); const selectable = mode === "DEMO" || Boolean(item.asset && compatibleImage); const selected = references.includes(item.id); const canChoose = selectable && (selected || replacementTarget !== null || canAddReference); return <div key={item.id} className={`pv3-explorer-entry ${selected ? "is-selected" : ""}`}><button type="button" disabled={!canChoose} title={!selectable ? "No hay un archivo de imagen registrado o verificado" : !canChoose ? `Límite del modelo (${referenceLimit}); elimina una referencia o sustituye una seleccionada` : `${item.status} · ${item.aliases.join(", ")}`} className={`pv3-explorer-card ${selected ? "is-selected" : ""}`} aria-pressed={selected} onClick={() => replacementTarget && !selected ? (onReplace(replacementTarget, item.id), setReplacementTarget(null)) : onToggle(item.id)}><Thumb item={item} sessionId={sessionId} lazy={!query}/><strong>{item.name}</strong><span>{selected ? "✓ Seleccionada" : replacementTarget && canChoose ? "Sustituir por esta referencia" : canChoose ? (isI2V ? "+ Elegir como fotograma final · Agregar al borrador" : "+ Agregar al borrador") : selectable ? `Límite alcanzado · ${referenceLimit} referencias` : `${item.status} · archivo no disponible`}</span>{recovered && recovered.hashRelation !== "MATCHES_REGISTERED_SOURCE" && <small>Alternativa verificada disponible · hash distinto o no comparable</small>}</button>{selected && <button type="button" className="pv3-secondary" aria-pressed={replacementTarget === item.id} disabled={!canReplaceReference} title={!canReplaceReference ? "Selecciona un modelo compatible para sustituir referencias" : undefined} onClick={() => setReplacementTarget(current => current === item.id ? null : item.id)}>{replacementTarget === item.id ? "Cancelar sustitución" : "Sustituir…"}</button>}</div>; })}{!visibleItems.length && <div className="pv3-empty" role="status"><strong>Sin referencias coincidentes</strong><p>Prueba otro nombre, ID o alias.</p></div>}</div><div className="pv3-explorer-foot"><span>{references.length} referencias seleccionadas · se conservan al cerrar</span><button type="button" className="pv3-primary-small" onClick={onClose}>Listo</button></div></section></div>;
}
function fromAsset(asset: Asset): Resource { return { id: asset.assetId, name: asset.displayName, kind: asset.type, status: asset.canonicalStatus, aliases: asset.aliases, asset }; }
type ProductionV3PrototypeProps = { onReturnToLauncher?: () => void; embedded?: boolean; managedSession?: ProjectSession; adaptationHandoff?: AdaptationHandoff; onReturnToAdaptation?: (handoff?: AdaptationHandoff) => void; onDraftFlushAvailable?: (flush: () => boolean) => void };
export default function ProductionV3Prototype({ onReturnToLauncher = () => window.location.assign("/"), embedded = false, managedSession, adaptationHandoff, onReturnToAdaptation, onDraftFlushAvailable }: ProductionV3PrototypeProps = {}) {
  const [sidebarExpanded, setSidebarExpanded] = useState(false); const [aspect, setAspect] = useState<Aspect>("9:16"); const [mode, setMode] = useState<Mode>(embedded ? "PROJECT" : "DEMO"); const [query, setQuery] = useState(""); const [kind, setKind] = useState("TODOS"); const [selectedId, setSelectedId] = useState<string | null>(null); const [references, setReferences] = useState<string[]>([]); const [explorerOpen, setExplorerOpen] = useState(false); const [prompt, setPrompt] = useState(""); const [activePanel, setActivePanel] = useState<"library" | "viewer" | "inspector">("viewer");
  const [layouts, setLayouts] = useState<LayoutPreferences>(() => typeof window === "undefined" ? defaultLayouts : readLayoutPreferences(window.localStorage));
  const resultsOpen = layouts[aspect].resultsOpen;
  const [panelsWidth, setPanelsWidth] = useState(0);
  const [workspaceHeight, setWorkspaceHeight] = useState(0);
  const panelsRef = useRef<HTMLDivElement>(null);
  const workspaceRef = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const node = panelsRef.current;
    if (!node) return;
    const measure = () => setPanelsWidth(node.getBoundingClientRect().width);
    measure();
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(measure);
    observer?.observe(node);
    window.addEventListener("resize", measure);
    return () => { observer?.disconnect(); window.removeEventListener("resize", measure); };
  }, []);
  useLayoutEffect(() => {
    const node = workspaceRef.current;
    if (!node) return;
    const measure = () => setWorkspaceHeight(node.getBoundingClientRect().height);
    measure();
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(measure);
    observer?.observe(node);
    window.addEventListener("resize", measure);
    return () => { observer?.disconnect(); window.removeEventListener("resize", measure); };
  }, []);
  useEffect(() => { try { window.localStorage.setItem(LAYOUT_STORAGE_KEY, JSON.stringify(layouts)); } catch { /* Private browsing can reject storage. */ } }, [layouts]);
  const availableWidth = Math.max(0, panelsWidth - 2 * DIVIDER_WIDTH);
  const widths = panelWidths(availableWidth, layouts[aspect]);
  const movePanelDivider = (divider: 1 | 2, distance: number, startingValue: number) => {
    if (!availableWidth) return;
    const current = panelWidths(availableWidth, layouts[aspect]);
    const adjustment = startingValue + distance - (divider === 1 ? current.left : current.middle);
    const next = moveDivider(current, divider, adjustment);
    setLayouts(previous => ({ ...previous, [aspect]: { ...previous[aspect], left: next.left / availableWidth, middle: next.middle / availableWidth } }));
  };
  const toggleResults = () => setLayouts(previous => ({ ...previous, [aspect]: { ...previous[aspect], resultsOpen: !previous[aspect].resultsOpen } }));
  const resetLayout = () => setLayouts(previous => ({ ...previous, [aspect]: { ...defaultLayouts[aspect] } }));
  const moveResultsDivider = (distance: number, startingValue: number) => {
    const height = Math.max(107, Math.min(resultHeightLimit(workspaceHeight), startingValue + distance));
    setLayouts(previous => ({ ...previous, [aspect]: { ...previous[aspect], resultsHeight: height } }));
  };
  const [session, setSession] = useState<ProjectSession | undefined>(managedSession); const [assets, setAssets] = useState<Asset[]>([]); const [loadState, setLoadState] = useState<LoadState>("LOADING"); const [error, setError] = useState(""); const [detectedAspect, setDetectedAspect] = useState(""); const [dimensions, setDimensions] = useState("");
  const [leavingProject, setLeavingProject] = useState(false); const [projectActionError, setProjectActionError] = useState("");
  const [models, setModels] = useState<EvoLinkVideoModel[]>([]); const [jobs, setJobs] = useState<VideoGenerationJob[]>([]); const [existingShots, setExistingShots] = useState<ManualVideoShot[]>([]); const [assetAvailability, setAssetAvailability] = useState<Record<string, string>>({}); const [recoveredVisuals, setRecoveredVisuals] = useState<RecoveredVisual[]>([]); const [recoveredIds, setRecoveredIds] = useState<ReadonlySet<string>>(new Set()); const [fileChoices, setFileChoices] = useState<Record<string, ReferenceFileChoice>>({}); const [recoveryState, setRecoveryState] = useState<RecoveryState>("IDLE");
  const [writingCollection, setWritingCollection] = useState<WritingCollection | null>(null); const [narrativeOriginNodeId, setNarrativeOriginNodeId] = useState(""); const [narrativeOriginLoading, setNarrativeOriginLoading] = useState(false); const [narrativeOriginError, setNarrativeOriginError] = useState("");
  const [viewMode, setViewMode] = useState<"FRAME" | "VIDEO">("FRAME");
  const [activeJob, setActiveJob] = useState<VideoGenerationJob | null>(null);
  const [activeVideoUrl, setActiveVideoUrl] = useState<string | null>(null);
  const [videoLoadError, setVideoLoadError] = useState("");
  const [confirmingGenerate, setConfirmingGenerate] = useState(false);
  const [generatingVideo, setGeneratingVideo] = useState(false);
  const [generateVideoError, setGenerateVideoError] = useState("");
  const [realEstimate, setRealEstimate] = useState<EvoLinkVideoEstimate>();
  const [confirmingRealGenerate, setConfirmingRealGenerate] = useState(false);
  const [submittingRealJob, setSubmittingRealJob] = useState(false);
  const [realJobError, setRealJobError] = useState("");
  useEffect(() => {
    return () => {
      if (activeVideoUrl) URL.revokeObjectURL(activeVideoUrl);
    };
  }, [activeVideoUrl]);
  const [estimate, setEstimate] = useState<EvoLinkPreflightEstimate>(); const [estimateError, setEstimateError] = useState(""); const [estimating, setEstimating] = useState(false);
  const [inspectorConfig, setInspectorConfig] = useState<DraftConfig | null>(null);
  const [modelCatalogReady, setModelCatalogReady] = useState(false);
  const [draftReady, setDraftReady] = useState(false);
  const [draftStatus, setDraftStatus] = useState<"IDLE" | "SAVING" | "SAVED" | "ERROR">("IDLE");
  const [draftSavedAt, setDraftSavedAt] = useState("");
  const [draftExists, setDraftExists] = useState(false);
  const [draftConflicts, setDraftConflicts] = useState<string[]>([]);
  const [exitAfterStorageFailure, setExitAfterStorageFailure] = useState<"change" | "close" | null>(null);
  const restoredProjectId = useRef("");
  const recoveredFiles = useMemo(() => new Map(recoveredVisuals.map(item => [item.assetId, item])), [recoveredVisuals]);
  const narrativeOriginChoices = useMemo(() => editorialOriginOptions(writingCollection, adaptationHandoff?.editorialWorkId), [writingCollection, adaptationHandoff?.editorialWorkId]);
  useEffect(() => { let alive = true; const loadAssets = async (current?: ProjectSession) => { setSession(current); if (!current) { setAssets([]); setLoadState("NO_SESSION"); return; } setMode("PROJECT"); setLoadState("LOADING"); try { const list = await api.get<Asset[]>(`/api/v1/projects/${encodeURIComponent(current.id)}/assets`); if (alive) { setAssets(list); setLoadState(list.length ? "READY" : "EMPTY"); } } catch (reason) { if (alive) { setError(reason instanceof Error ? reason.message : "Error de catálogo"); setLoadState("ERROR"); } } }; if (managedSession) { void loadAssets(managedSession); } else { void api.initializeExistingSessionReadOnly().then(current => { if (alive) return loadAssets(current); }).catch(reason => { if (alive) { setError(reason instanceof Error ? reason.message : "Servidor local no disponible"); setLoadState("ERROR"); } }); } return () => { alive = false; }; }, [managedSession?.id]);
  const resources = useMemo<Resource[]>(() => mode === "DEMO" ? demoResources.map(demo => ({ id: demo.id, name: demo.name, kind: demo.kind, status: demo.status, aliases: [], aspect: demo.aspect, src: demo.src, demo })) : assets.filter(asset => visualAssetTypes.has(asset.type.toUpperCase())).map(fromAsset), [mode, assets]);
  const visibleResources = useMemo(() => resources.filter(item => (kind === "TODOS" || item.kind === kind) && `${item.name} ${item.id} ${item.kind} ${item.aliases.join(" ")} ${item.asset?.originalFileNames?.join(" ") ?? ""}`.toLocaleLowerCase("es").includes(query.toLocaleLowerCase("es").trim())), [resources, kind, query]);
  const selected = resources.find(item => item.id === selectedId); const selectedReferences = references.map(id => resources.find(item => item.id === id)).filter((item): item is Resource => Boolean(item));
  useEffect(() => {
    let alive = true;
    if (mode !== "PROJECT" || !session) return;
    void Promise.all([api.listEvoLinkVideoModels(session.id), api.listVideoJobs(session.id), api.listManualVideoShots(session.id)]).then(([catalog, existingJobs, shots]) => {
      if (alive) {
        setModels(catalog);
        setJobs(existingJobs);
        setExistingShots(shots);
        setModelCatalogReady(true);
        for (const j of existingJobs) {
          if (j.executionKind === "REAL" && (j.status === "QUEUED" || j.status === "RUNNING")) {
            trackRealJob(j.jobId);
          }
        }
      }
    }).catch(reason => { if (alive) { setEstimateError(reason instanceof Error ? reason.message : "No se pudieron leer modelos, shots y jobs."); setModelCatalogReady(true); } });
    setRecoveryState("LOADING");
    void api.listRecoveredVisuals(session.id).then(recovered => { if (alive) { const available = recovered.filter(item => item.available); setRecoveredVisuals(available); setRecoveredIds(new Set(available.map(item => item.assetId))); setRecoveryState("READY"); } }).catch(() => { if (alive) setRecoveryState("ERROR"); });
    return () => { alive = false; };
  }, [mode, session?.id]);
  useEffect(() => {
    if (mode !== "PROJECT" || !session || !adaptationHandoff) { setWritingCollection(null); setNarrativeOriginError(""); setNarrativeOriginLoading(false); return; }
    let alive = true;
    setNarrativeOriginLoading(true); setNarrativeOriginError("");
    void api.getWritingCollection(session.id).then(collection => { if (alive) setWritingCollection(collection); }).catch(reason => { if (alive) { setWritingCollection(null); setNarrativeOriginError(reason instanceof Error ? reason.message : "No se pudo leer la colección editorial."); } }).finally(() => { if (alive) setNarrativeOriginLoading(false); });
    return () => { alive = false; };
  }, [mode, session?.id, adaptationHandoff?.workId]);
  useEffect(() => {
    if (mode !== "PROJECT" || !session || !["READY", "EMPTY"].includes(loadState) || !modelCatalogReady || recoveryState !== "READY" || restoredProjectId.current === session.stableProjectId) return;
    restoredProjectId.current = session.stableProjectId;
    setDraftReady(false); setDraftConflicts([]); setEstimate(undefined); setEstimateError("");
    if (!session.stableProjectId) { setDraftStatus("ERROR"); setDraftConflicts(["El servidor no entregó una identidad estable para este proyecto; no se guardará un borrador por nombre o sesión."]); setDraftReady(true); return; }
    let draft: ProductionDraft | null = null;
    try { draft = readProductionDraft(window.localStorage, session.stableProjectId); }
    catch { setDraftStatus("ERROR"); }
    if (!draft) { setDraftExists(false); setDraftSavedAt(""); setDraftReady(true); return; }
    const validIds = new Set(assets.filter(asset => visualAssetTypes.has(asset.type.toUpperCase())).map(asset => asset.assetId));
    const conflicts: string[] = [];
    const selectedAssetId = draft.selectedAssetId && validIds.has(draft.selectedAssetId) ? draft.selectedAssetId : null;
    if (draft.selectedAssetId && !selectedAssetId) conflicts.push(`El fotograma ${draft.selectedAssetId} ya no está en el catálogo y no se restauró.`);
    const referenceAssetIds = draft.referenceAssetIds.filter(id => { const valid = validIds.has(id); if (!valid) conflicts.push(`La referencia ${id} ya no está en el catálogo y no se restauró.`); return valid; });
    const availableModels = models.filter(model => model.submitReady && ["TEXT_TO_VIDEO", "IMAGE_TO_VIDEO", "REFERENCE_TO_VIDEO"].includes(model.mode));
    const model = availableModels.find(entry => entry.id === draft?.config.modelId);
    let config: DraftConfig | null = draft.config;
    if (!model) { conflicts.push(`El modelo ${draft.config.modelId || "guardado"} ya no está disponible. Selecciona un modelo nuevo.`); config = null; }
    else {
      const referenceLimit = Math.max(0, model.maxImages - (selectedAssetId ? 1 : 0));
      if (referenceAssetIds.length > referenceLimit) { referenceAssetIds.splice(referenceLimit); conflicts.push(`Se omitieron referencias que excedían el límite del modelo ${model.name}.`); }
      const durationValues = model.duration.values ?? Array.from({ length: model.duration.max - model.duration.min + 1 }, (_, index) => model.duration.min + index);
      const durationValid = durationValues.includes(draft.config.duration);
      const qualityValid = model.resolutions.includes(draft.config.quality);
      const aspectValid = model.aspectRatios.includes(draft.config.aspectRatio);
      const audioValid = !draft.config.generateAudio || model.capabilities.nativeAudio === "VERIFIED" && model.generationAudioParameter === "generate_audio";
      if (!durationValid || !qualityValid || !aspectValid || !audioValid) {
        conflicts.push(`La configuración guardada ya no es compatible con ${model.name}; se restauró solo lo que sigue disponible.`);
        config = { providerId: "evolink", modelId: model.id, duration: durationValid ? draft.config.duration : durationValues[0] ?? model.duration.min, quality: qualityValid ? draft.config.quality : model.resolutions[0] ?? "", aspectRatio: aspectValid ? draft.config.aspectRatio : (model.aspectRatios[0] === "16:9" ? "16:9" : "9:16"), generateAudio: audioValid && draft.config.generateAudio };
      }
    }
    const activeFileIds = new Set([...(selectedAssetId ? [selectedAssetId] : []), ...referenceAssetIds]);
    const restoredChoices = (draft.referenceFiles ?? []).filter(file => { const recovered = recoveredFiles.get(file.assetId); const valid = activeFileIds.has(file.assetId) && recovered?.path === file.path && recovered.sha256 === file.sha256; if (!valid) conflicts.push(`La elección de archivo para ${file.assetId} cambió o ya no está verificada; elige el archivo de nuevo.`); return valid; });
    setSelectedId(selectedAssetId); setReferences(referenceAssetIds); setFileChoices(Object.fromEntries(restoredChoices.map(file => [file.assetId, file]))); setPrompt(draft.prompt); setInspectorConfig(config);
    if (config) setAspect(config.aspectRatio);
    setEstimate(undefined); setEstimateError(""); setDraftConflicts(conflicts); setDraftExists(true); setDraftSavedAt(draft.updatedAt); setDraftStatus("SAVED"); setDraftReady(true);
  }, [mode, session?.id, loadState, modelCatalogReady, recoveryState, recoveredVisuals, assets, models]);
  const hasDraftChanges = Boolean(selectedId || references.length || prompt.trim() || inspectorConfig || aspect !== "9:16");
  const saveDraftNow = (): boolean => {
    if (!session || mode !== "PROJECT" || !hasDraftChanges) return true;
    setDraftStatus("SAVING");
    const defaultModel = models.find(model => model.submitReady && ["TEXT_TO_VIDEO", "IMAGE_TO_VIDEO", "REFERENCE_TO_VIDEO"].includes(model.mode));
    const config = inspectorConfig ?? (defaultModel ? { providerId: "evolink" as const, modelId: defaultModel.id, duration: defaultModel.duration.values?.[0] ?? defaultModel.duration.min, quality: defaultModel.resolutions[0] ?? "", aspectRatio: aspect, generateAudio: defaultModel.generationAudioParameter === "generate_audio" } : { providerId: "evolink" as const, modelId: "", duration: 4, quality: "", aspectRatio: aspect, generateAudio: false });
    try {
      if (!session.stableProjectId) throw new Error("No hay identidad estable del proyecto.");
      const saved = writeProductionDraft(window.localStorage, { projectId: session.stableProjectId, selectedAssetId: selectedId, referenceAssetIds: references, referenceFiles: Object.values(fileChoices), prompt, config });
      setDraftStatus("SAVED"); setDraftSavedAt(saved.updatedAt); setDraftExists(true); return true;
    } catch { setDraftStatus("ERROR"); return false; }
  };
  const saveDraftRef = useRef(saveDraftNow); saveDraftRef.current = saveDraftNow;
  useEffect(() => { onDraftFlushAvailable?.(() => saveDraftRef.current()); return () => onDraftFlushAvailable?.(() => true); }, [onDraftFlushAvailable]);
  useEffect(() => () => { saveDraftRef.current(); }, []);
  useEffect(() => {
    if (!draftReady || mode !== "PROJECT" || !session || !hasDraftChanges) return;
    setDraftStatus("SAVING");
    const timer = window.setTimeout(() => { saveDraftNow(); }, DRAFT_SAVE_DEBOUNCE_MS);
    return () => window.clearTimeout(timer);
  }, [draftReady, mode, session?.id, selectedId, references, fileChoices, prompt, inspectorConfig, aspect]);
  useEffect(() => {
    let alive = true;
    if (mode !== "PROJECT" || !session) { setAssetAvailability({}); return; }
    const candidates = [selected, ...selectedReferences].filter((item): item is Resource => Boolean(item));
    for (const resource of candidates) {
      if (assetAvailability[resource.id]) continue;
      setAssetAvailability(current => ({ ...current, [resource.id]: "LOADING" }));
      const readPreview = api.getAssetPreviewBlob(session.id, resource.id);
      void readPreview.then(() => { if (alive) setAssetAvailability(current => ({ ...current, [resource.id]: "READY" })); }).catch(error => { const state = error instanceof ApiError && error.code === "MEDIA_NOT_FOUND" ? "MISSING" : error instanceof ApiError && error.code === "MEDIA_INTEGRITY_FAILED" ? "INTEGRITY" : error instanceof ApiError && error.code === "MEDIA_HASH_AMBIGUOUS" ? "AMBIGUOUS" : "ERROR"; if (alive) setAssetAvailability(current => ({ ...current, [resource.id]: state })); });
    }
    return () => { alive = false; };
  }, [mode, session?.id, selectedId, references, assets, recoveredIds, recoveryState]);
  const requestPreflight = async (model: EvoLinkVideoModel, parameters: EvoLinkVideoParameters, referenceFiles: ReferenceFileChoice[]) => {
    if (!session || mode !== "PROJECT" || !selected) return;
    setEstimating(true); setEstimate(undefined); setRealEstimate(undefined); setEstimateError(""); setRealJobError("");
    try {
      const referenceAssetIds = [selected.id, ...selectedReferences.map(reference => reference.id)];
      if (loadedShotId) {
        const result = await api.estimateVideoShot(session.id, {
          shotId: loadedShotId,
          modelId: model.id,
          parameters,
          referenceAssetIds,
          referenceFiles,
        });
        setEstimate(result.estimate);
        setRealEstimate(result.estimate);
      } else {
        const result = await api.preflightVideoEstimate(session.id, {
          prompt,
          modelId: model.id,
          parameters,
          referenceAssetIds,
          referenceFiles,
        });
        setEstimate(result.estimate);
        setRealEstimate(undefined);
      }
    } catch (reason) { setEstimateError(reason instanceof Error ? reason.message : "No se pudo consultar la estimación pública."); }
    finally { setEstimating(false); }
  };
  const [savingShot, setSavingShot] = useState(false);
  const [saveShotMessage, setSaveShotMessage] = useState("");
  const [saveShotError, setSaveShotError] = useState("");
  const [loadedShotId, setLoadedShotId] = useState<string | null>(null);
  const activeShotLink = existingShots.find(shot => shot.shotId === loadedShotId)?.adaptationLink;
  const [pendingLoadShot, setPendingLoadShot] = useState<ManualVideoShot | null>(null);
  const selectMode = (next: Mode) => { if (next === mode) return; setMode(next); setQuery(""); setKind("TODOS"); setSelectedId(null); setReferences([]); setFileChoices({}); setPrompt(""); setInspectorConfig(null); setEstimate(undefined); setRealEstimate(undefined); setEstimateError(""); setRealJobError(""); setDraftReady(false); setDraftStatus("IDLE"); setLoadedShotId(null); setSaveShotMessage(""); setSaveShotError(""); setActiveJob(null); if (activeVideoUrl) { URL.revokeObjectURL(activeVideoUrl); setActiveVideoUrl(null); } setViewMode("FRAME"); setConfirmingGenerate(false); setConfirmingRealGenerate(false); setGeneratingVideo(false); setSubmittingRealJob(false); setGenerateVideoError(""); if (next === "PROJECT") restoredProjectId.current = ""; };
  const leaveProject = async (action: "change" | "close", discardUnsaved = false) => {
    if (!discardUnsaved && !saveDraftNow()) { setExitAfterStorageFailure(action); return; }
    setLeavingProject(true); setProjectActionError("");
    try {
      await api.closeProject();
      setSession(undefined); setAssets([]); setSelectedId(null); setReferences([]); setFileChoices({}); setPrompt(""); setInspectorConfig(null); setEstimate(undefined); setRealEstimate(undefined); setEstimateError(""); setRealJobError(""); setModels([]); setJobs([]); setExistingShots([]); setAssetAvailability({}); setRecoveredVisuals([]); setRecoveredIds(new Set()); setDetectedAspect(""); setDimensions(""); setQuery(""); setKind("TODOS"); setMode("DEMO"); setLoadState("NO_SESSION"); setDraftReady(false); setDraftConflicts([]); setExitAfterStorageFailure(null); setLoadedShotId(null); setSaveShotMessage(""); setSaveShotError(""); setActiveJob(null); if (activeVideoUrl) { URL.revokeObjectURL(activeVideoUrl); setActiveVideoUrl(null); } setViewMode("FRAME"); setConfirmingGenerate(false); setConfirmingRealGenerate(false); setGeneratingVideo(false); setSubmittingRealJob(false); setGenerateVideoError("");
      onReturnToLauncher();
    } catch (reason) {
      setProjectActionError(reason instanceof Error ? reason.message : `No se pudo ${action === "change" ? "cambiar" : "cerrar"} el proyecto.`);
    } finally { setLeavingProject(false); }
  };
  const discardDraft = () => {
    if (!session) return;
    try { if (!session.stableProjectId) throw new Error("No hay identidad estable del proyecto."); discardProductionDraft(window.localStorage, session.stableProjectId); setSelectedId(null); setReferences([]); setFileChoices({}); setPrompt(""); setInspectorConfig(null); setAspect("9:16"); setEstimate(undefined); setRealEstimate(undefined); setEstimateError(""); setRealJobError(""); setDraftExists(false); setDraftSavedAt(""); setDraftStatus("IDLE"); setDraftConflicts([]); setLoadedShotId(null); setSaveShotMessage(""); setSaveShotError(""); setActiveJob(null); if (activeVideoUrl) { URL.revokeObjectURL(activeVideoUrl); setActiveVideoUrl(null); } setViewMode("FRAME"); setConfirmingGenerate(false); setConfirmingRealGenerate(false); }
    catch { setDraftStatus("ERROR"); }
  };
  const referenceModels = models.filter(model => model.submitReady && (model.mode === "TEXT_TO_VIDEO" || model.mode === "IMAGE_TO_VIDEO" || model.mode === "REFERENCE_TO_VIDEO"));
  const referenceModel = referenceModels.find(model => model.id === inspectorConfig?.modelId) ?? referenceModels[0];
  const duration = inspectorConfig && inspectorConfig.modelId === referenceModel?.id ? inspectorConfig.duration : referenceModel?.duration.values?.[0] ?? referenceModel?.duration.min ?? 4;
  const quality = inspectorConfig && inspectorConfig.modelId === referenceModel?.id ? inspectorConfig.quality : referenceModel?.resolutions[0] ?? "";
  const audio = inspectorConfig && inspectorConfig.modelId === referenceModel?.id ? inspectorConfig.generateAudio : referenceModel?.generationAudioParameter === "generate_audio";
  const additionalImageLimit = Math.max(0, (referenceModel?.maxImages ?? 0) - (selectedId ? 1 : 0));
  const toggleReference = (id: string) => { setEstimate(undefined); setRealEstimate(undefined); setEstimateError(""); setRealJobError(""); setSaveShotMessage(""); setSaveShotError(""); if (references.includes(id)) { setReferences(current => current.filter(value => value !== id)); setFileChoices(current => { const next = { ...current }; delete next[id]; return next; }); return; } if (mode !== "DEMO" && (!referenceModel || referenceModel.mode === "TEXT_TO_VIDEO" || references.length >= additionalImageLimit)) return; setReferences(current => [...current, id]); };
  const replaceReference = (oldId: string, newId: string) => { if (!references.includes(oldId) || references.includes(newId) || mode !== "DEMO" && (!referenceModel || referenceModel.mode === "TEXT_TO_VIDEO")) return; setEstimate(undefined); setRealEstimate(undefined); setEstimateError(""); setRealJobError(""); setSaveShotMessage(""); setSaveShotError(""); setReferences(current => current.map(id => id === oldId ? newId : id)); setFileChoices(current => { const next = { ...current }; delete next[oldId]; return next; }); };
  const chooseRecoveredFile = (assetId: string) => { const recovered = recoveredFiles.get(assetId); if (!recovered) return; setEstimate(undefined); setRealEstimate(undefined); setEstimateError(""); setRealJobError(""); setSaveShotMessage(""); setSaveShotError(""); setFileChoices(current => { if (current[assetId]?.path === recovered.path && current[assetId]?.sha256 === recovered.sha256) { const next = { ...current }; delete next[assetId]; return next; } return { ...current, [assetId]: { assetId, path: recovered.path, sha256: recovered.sha256 } }; }); };
  const pickResource = (id: string) => { setEstimate(undefined); setRealEstimate(undefined); setEstimateError(""); setRealJobError(""); setSaveShotMessage(""); setSaveShotError(""); setSelectedId(id); setDetectedAspect(""); setDimensions(""); setActivePanel("viewer"); };

  const handleSaveShot = async () => {
    if (savingShot || mode !== "PROJECT" || !session || !selected || !prompt.trim()) return;
    if (session.mode !== "READ_WRITE") {
      setSaveShotError("El proyecto está en modo solo lectura.");
      return;
    }
    setSavingShot(true);
    setSaveShotMessage("");
    setSaveShotError("");
    try {
      const requiredAssets = [selected, ...selectedReferences].filter((resource): resource is Resource => Boolean(resource));
      const choices = requiredAssets.flatMap(resource => fileChoices[resource.id] ? [fileChoices[resource.id]!] : []);
      const newShot = await api.createManualVideoShot(session.id, {
        name: (selected.name ? `${selected.name} · ${aspect}` : undefined),
        prompt: prompt.trim(),
        referenceAssetId: selected.id,
        durationSeconds: duration,
        aspectRatio: aspect,
        referenceAssetIds: references.length ? references : undefined,
        referenceFiles: choices.length ? choices.map(c => ({
          assetId: c.assetId,
          path: c.path,
          sha256: c.sha256,
        })) : undefined,
        modelId: referenceModel?.id || undefined,
        quality: quality || undefined,
        generateAudio: audio,
        ...(adaptationHandoff ? { adaptationLink: { workId: adaptationHandoff.workId, strategyId: adaptationHandoff.strategyId, ...(narrativeOriginNodeId ? { narrativeOriginNodeId } : {}) } } : {}),
      });
      setExistingShots(current => [...current.filter(s => s.shotId !== newShot.shotId), newShot]);
      setLoadedShotId(newShot.shotId);
      setRealEstimate(undefined);
    setSaveShotMessage(adaptationHandoff ? `Shot guardado y vinculado a ${adaptationHandoff.workTitle}${newShot.adaptationLink?.narrativeOrigin ? ` · ${newShot.adaptationLink.narrativeOrigin.label}` : ""}.` : `Shot guardado: ${newShot.shotId.slice(0, 8)}`);
    } catch (reason) {
      setSaveShotError(reason instanceof Error ? reason.message : "No se pudo guardar el shot en el proyecto.");
    } finally {
      setSavingShot(false);
    }
  };

  const handlePlayJob = async (job: VideoGenerationJob) => {
    if (!session) return;
    setVideoLoadError("");
    setActiveJob(job);
    setViewMode("VIDEO");
    try {
      const blob = await api.getVideoResultBlob(session.id, job.jobId);
      if (activeVideoUrl) {
        URL.revokeObjectURL(activeVideoUrl);
      }
      const url = URL.createObjectURL(blob);
      setActiveVideoUrl(url);
    } catch (reason) {
      setVideoLoadError(reason instanceof Error ? reason.message : "No se pudo recuperar el archivo MP4.");
    }
  };

  const handleExecuteGeneration = async () => {
    if (!session || !loadedShotId || generatingVideo) return;
    if (session.mode === "READ_ONLY") {
      setGenerateVideoError("Generación no permitida en modo solo lectura.");
      setConfirmingGenerate(false);
      return;
    }
    setGeneratingVideo(true);
    setGenerateVideoError("");
    try {
      const job = await api.simulateVideoShot(session.id, loadedShotId);
      setJobs(current => [job, ...current.filter(j => j.jobId !== job.jobId)]);
      setConfirmingGenerate(false);
      await handlePlayJob(job);
    } catch (reason) {
      setGenerateVideoError(reason instanceof Error ? reason.message : "Error al generar video simulado.");
    } finally {
      setGeneratingVideo(false);
    }
  };

  const [retryingJobId, setRetryingJobId] = useState<string | null>(null);

  function trackRealJob(jobId: string) {
    if (!session) return;
    let consecutiveErrors = 0;
    const interval = setInterval(async () => {
      try {
        const updated = await api.getVideoJob(session.id, jobId);
        consecutiveErrors = 0;
        setJobs(current => [updated, ...current.filter(j => j.jobId !== updated.jobId)]);
        if (updated.status === "SUCCEEDED") {
          clearInterval(interval);
          await handlePlayJob(updated);
        } else if (updated.status === "COMPLETED_PENDING_IMPORT") {
          clearInterval(interval);
          setRealJobError(updated.error || "Completado en EvoLink — pendiente de importar");
        } else if (["FAILED", "CANCELLED", "SUBMISSION_UNKNOWN"].includes(updated.status)) {
          clearInterval(interval);
          if (updated.error) {
            setRealJobError(updated.error);
          }
        }
      } catch (reason) {
        consecutiveErrors++;
        if (consecutiveErrors >= 5) {
          clearInterval(interval);
          setRealJobError(reason instanceof Error ? reason.message : "Error al consultar estado del job en EvoLink.");
        }
      }
    }, 3000);
  }

  const handleRetryImport = async (job: VideoGenerationJob, file?: File) => {
    if (!session) return;
    setRetryingJobId(job.jobId);
    setRealJobError("");
    try {
      let manualBase64: string | undefined;
      if (file) {
        const buffer = await file.arrayBuffer();
        let binary = "";
        const bytes = new Uint8Array(buffer);
        const len = bytes.byteLength;
        for (let i = 0; i < len; i++) {
          binary += String.fromCharCode(bytes[i]!);
        }
        manualBase64 = btoa(binary);
      }
      const updated = await api.retryImportVideoJob(session.id, job.jobId, manualBase64);
      setJobs(current => [updated, ...current.filter(j => j.jobId !== updated.jobId)]);
      if (updated.status === "SUCCEEDED") {
        await handlePlayJob(updated);
      } else if (updated.status === "COMPLETED_PENDING_IMPORT") {
        setRealJobError(updated.error || "La descarga sigue pendiente. Puedes cargar el archivo MP4 manualmente.");
      }
    } catch (reason) {
      setRealJobError(reason instanceof Error ? reason.message : "Error al reintentar la importación del video.");
    } finally {
      setRetryingJobId(null);
    }
  };

  const handleExecuteRealGeneration = async () => {
    if (!session || !loadedShotId || !realEstimate || !referenceModel || submittingRealJob) return;
    if (session.mode === "READ_ONLY") {
      setRealJobError("Generación no permitida en modo solo lectura.");
      setConfirmingRealGenerate(false);
      return;
    }
    if (Date.now() > new Date(realEstimate.freshUntil).getTime()) {
      setRealJobError("La cotización venció. Consulta una nueva estimación.");
      setConfirmingRealGenerate(false);
      return;
    }

    setSubmittingRealJob(true);
    setRealJobError("");

    const requiredAssets = [selected, ...selectedReferences].filter((resource): resource is Resource => Boolean(resource));
    const choices = requiredAssets.flatMap(resource => fileChoices[resource.id] ? [fileChoices[resource.id]!] : []);

    try {
      const job = await api.submitEvoLinkVideo(session.id, {
        shotId: loadedShotId,
        modelId: referenceModel.id,
        parameters: {
          duration,
          quality,
          aspectRatio: aspect,
          generateAudio: audio,
        },
        referenceAssetIds: requiredAssets.map(r => r.id),
        referenceFiles: choices.length ? choices.map(c => ({
          assetId: c.assetId,
          path: c.path,
          sha256: c.sha256,
        })) : undefined,
        estimateId: realEstimate.estimateId,
        confirmCost: true,
      });

      setRealEstimate(undefined);
      setJobs(current => [job, ...current.filter(j => j.jobId !== job.jobId)]);
      setConfirmingRealGenerate(false);

      if (job.status === "SUCCEEDED") {
        await handlePlayJob(job);
      } else if (job.status === "COMPLETED_PENDING_IMPORT") {
        setRealJobError(job.error || "Completado en EvoLink — pendiente de importar");
      } else if (job.status === "FAILED") {
        setRealJobError(job.error || "La generación falló en EvoLink.");
      } else if (job.status === "SUBMISSION_UNKNOWN") {
        setRealJobError("El envío al proveedor devolvió un estado desconocido. Consulta el estado del job antes de reintentar.");
      } else {
        trackRealJob(job.jobId);
      }
    } catch (reason) {
      setRealJobError(reason instanceof Error ? reason.message : "Error al enviar la generación a EvoLink.");
    } finally {
      setSubmittingRealJob(false);
    }
  };

  const applyShot = (shot: ManualVideoShot) => {
    setNarrativeOriginNodeId(shot.adaptationLink?.narrativeOrigin?.nodeId ?? "");
    const targetAsset = resources.find(r => r.id === shot.referenceAssetId);
    const conflicts: string[] = [];
    if (targetAsset) {
      setSelectedId(targetAsset.id);
    } else {
      conflicts.push(`El fotograma ${shot.referenceAssetId} no está disponible en este proyecto.`);
    }

    const validRefIds: string[] = [];
    for (const refId of (shot.referenceAssetIds ?? [])) {
      if (resources.some(r => r.id === refId)) {
        validRefIds.push(refId);
      } else {
        conflicts.push(`La referencia ${refId} ya no está en el catálogo y no se restauró.`);
      }
    }
    setReferences(validRefIds);

    const choices: Record<string, ReferenceFileChoice> = {};
    if (shot.referenceFiles) {
      for (const file of shot.referenceFiles) {
        choices[file.assetId] = { assetId: file.assetId, path: file.path, sha256: file.sha256 };
      }
    }
    setFileChoices(choices);

    setPrompt(shot.prompt);
    setAspect(shot.aspectRatio);

    const availableModels = models.filter(m => m.submitReady && ["TEXT_TO_VIDEO", "IMAGE_TO_VIDEO", "REFERENCE_TO_VIDEO"].includes(m.mode));
    const matchedModel = shot.modelId ? availableModels.find(m => m.id === shot.modelId) : undefined;
    if (shot.modelId && !matchedModel) {
      conflicts.push(`El modelo ${shot.modelId} no está disponible en el catálogo actual.`);
    }
    const activeModel = matchedModel ?? availableModels[0];
    if (activeModel) {
      setInspectorConfig({
        providerId: "evolink",
        modelId: activeModel.id,
        duration: shot.durationSeconds ?? activeModel.duration.values?.[0] ?? activeModel.duration.min ?? 4,
        quality: shot.quality ?? activeModel.resolutions[0] ?? "",
        aspectRatio: shot.aspectRatio,
        generateAudio: shot.generateAudio ?? (activeModel.generationAudioParameter === "generate_audio"),
      });
    }

    setEstimate(undefined);
    setRealEstimate(undefined);
    setEstimateError("");
    setRealJobError("");
    setSaveShotMessage("");
    setSaveShotError("");
    setLoadedShotId(shot.shotId);
    setDraftConflicts(conflicts);
    setActivePanel("inspector");
  };

  const handleLoadShot = (shot: ManualVideoShot) => {
    if (hasDraftChanges) {
      setPendingLoadShot(shot);
      return;
    }
    applyShot(shot);
  };

  return <div className={`pv3-root ${embedded ? "is-embedded" : ""} ${sidebarExpanded ? "has-expanded-sidebar" : ""}`} data-aspect={aspect} data-panel={activePanel} data-mode={mode}>
    {!embedded && <Sidebar expanded={sidebarExpanded} onToggle={() => setSidebarExpanded(value => !value)} mode={mode} session={session} leaving={leavingProject} error={projectActionError} onProjectAction={action => { void leaveProject(action); }}/>}<main className="pv3-main"><header className="pv3-topbar"><div className="pv3-topbar-left"><span className="pv3-project-label">PROYECTO <strong>{mode === "PROJECT" ? session?.metadata.name ?? "Sin proyecto abierto" : "Prototipo visual"}</strong></span><span className="pv3-breadcrumb">▤ &nbsp; Producción <i>/</i> Workspace V3</span></div><div className="pv3-topbar-right">{mode === "PROJECT" && session && <span className={`pv3-draft-status is-${draftStatus.toLowerCase()}`} role="status" aria-live="polite">{!draftReady ? "Comprobando borrador local…" : draftStatus === "SAVING" ? "Guardando borrador..." : draftStatus === "ERROR" ? "No se pudo guardar el borrador" : draftStatus === "SAVED" ? `Borrador guardado localmente${draftSavedAt ? ` · ${new Date(draftSavedAt).toLocaleTimeString("es-MX", { hour: "2-digit", minute: "2-digit" })}` : ""}` : "Sin cambios locales"}</span>}<span className="pv3-local-dot"/> LOCAL <DemoBadge>{mode === "DEMO" ? "DEMO" : session?.mode === "READ_WRITE" ? "LECTURA Y ESCRITURA" : "SOLO LECTURA"}</DemoBadge></div></header>
      <div className="pv3-workspace" ref={workspaceRef} aria-busy={mode === "PROJECT" && Boolean(session) && !draftReady} inert={mode === "PROJECT" && Boolean(session) && !draftReady}><div className="pv3-toolbar"><div className="pv3-toolbar-title"><span className="pv3-kicker">{mode === "DEMO" ? "LABORATORIO VISUAL · DEMO" : session?.mode === "READ_WRITE" ? "PROYECTO · EDICIÓN" : session ? "PROYECTO · SOLO LECTURA" : "PROYECTO · SIN SESIÓN ABIERTA"}</span><h1>Producción</h1><p>{mode === "DEMO" ? "Explora el workspace visual con recursos ilustrativos." : session?.mode === "READ_WRITE" ? "Catálogo, guardado de shots y generación en el proyecto actual." : session ? "Catálogo y vistas previas del proyecto actual; borrador solo local." : "No se abrirá ningún proyecto automáticamente."}</p>{(adaptationHandoff||activeShotLink)&&<div className="pv3-adaptation-origin" role="status"><strong>{activeShotLink?`Shot vinculado a ${activeShotLink.workTitle}`:`Continuación de Adaptación · ${adaptationHandoff!.workTitle}`}</strong><span>{activeShotLink?"Este shot conserva su vínculo persistente con la obra y la estrategia.":"Al guardar un shot, quedará vinculado de forma permanente a esta obra y estrategia."} <small>Estrategia de Adaptación · {activeShotLink?.strategyId??adaptationHandoff!.strategyId}</small></span></div>}</div><div className="pv3-toolbar-actions">{!embedded && <div className="pv3-segment pv3-mode-switch" role="group" aria-label="Fuente de recursos"><button type="button" aria-pressed={mode === "DEMO"} onClick={() => selectMode("DEMO")}>DEMO</button><button type="button" aria-pressed={mode === "PROJECT"} onClick={() => selectMode("PROJECT")}>Proyecto</button></div>}{embedded && mode === "PROJECT" && session && <span className={`pv3-draft-status is-${draftStatus.toLowerCase()}`} role="status" aria-live="polite">{!draftReady ? "Comprobando borrador local…" : draftStatus === "SAVING" ? "Guardando borrador…" : draftStatus === "ERROR" ? "Error al guardar borrador local" : draftStatus === "SAVED" ? `Borrador guardado localmente${draftSavedAt ? ` · ${new Date(draftSavedAt).toLocaleTimeString("es-MX", { hour: "2-digit", minute: "2-digit" })}` : ""}` : "Sin cambios locales"}</span>}{(adaptationHandoff||activeShotLink)&&onReturnToAdaptation&&<button type="button" className="pv3-secondary" onClick={() => onReturnToAdaptation(activeShotLink?{workId:activeShotLink.workId,workTitle:activeShotLink.workTitle,strategyId:activeShotLink.strategyId}:adaptationHandoff)}>Volver a Adaptación</button>}<div className="pv3-segment" role="group" aria-label="Formato del workspace"><button type="button" aria-pressed={aspect === "9:16"} onClick={() => setAspect("9:16")}>▯ &nbsp; 9:16</button><button type="button" aria-pressed={aspect === "16:9"} onClick={() => setAspect("16:9")}>▭ &nbsp; 16:9</button></div><button type="button" className="pv3-secondary pv3-layout-reset" onClick={resetLayout}>Restablecer distribución</button><button type="button" className="pv3-secondary pv3-results-toggle" aria-expanded={resultsOpen} onClick={toggleResults}>▤ &nbsp; Shots y resultados {resultsOpen ? "⌄" : "⌃"}</button>{mode === "PROJECT" && session && draftExists && <button type="button" className="pv3-secondary" onClick={discardDraft}>Descartar borrador</button>}</div></div>
        {mode === "PROJECT" && !session && <div className="pv3-project-empty" role="status">No hay una sesión abierta en esta pestaña. <a href="/">Volver al launcher de Vertoria</a> y abre un proyecto desde su flujo habitual; el laboratorio no abre proyectos.</div>}{loadState === "ERROR" && mode === "PROJECT" && <div className="pv3-project-error" role="alert">{error} <button type="button" onClick={() => { setLoadState("LOADING"); if (session) void api.get<Asset[]>(`/api/v1/projects/${encodeURIComponent(session.id)}/assets`).then(list => { setAssets(list); setLoadState(list.length ? "READY" : "EMPTY"); }).catch(reason => { setError(reason instanceof Error ? reason.message : "Error de catálogo"); setLoadState("ERROR"); }); }}>Reintentar lectura</button></div>}{mode === "PROJECT" && draftConflicts.length > 0 && <div className="pv3-project-error" role="alert"><span>{draftConflicts.join(" ")}</span></div>}
        <div className="pv3-mobile-tabs" role="group" aria-label="Panel activo"><button type="button" aria-pressed={activePanel === "library"} onClick={() => setActivePanel("library")}>Biblioteca</button><button type="button" aria-pressed={activePanel === "viewer"} onClick={() => setActivePanel("viewer")}>Visor</button><button type="button" aria-pressed={activePanel === "inspector"} onClick={() => setActivePanel("inspector")}>Inspector</button></div>
        <div className="pv3-panels" ref={panelsRef} style={availableWidth ? { gridTemplateColumns: `${widths.left}px ${DIVIDER_WIDTH}px ${widths.middle}px ${DIVIDER_WIDTH}px minmax(0, 1fr)` } : undefined}>
          <ResourceLibrary items={visibleResources} selectedId={selectedId} onSelect={pickResource} query={query} onQuery={setQuery} kind={kind} onKind={setKind} onOpenReferences={() => setExplorerOpen(true)} sessionId={session?.id} state={mode === "DEMO" ? "READY" : !session && loadState === "IDLE" ? "NO_SESSION" : loadState} mode={mode} recoveredIds={recoveredIds} recoveryState={recoveryState}/>
          <WorkspaceSeparator className="pv3-panel-separator pv3-panel-separator-first" label={aspect === "9:16" ? "Redimensionar biblioteca e inspector" : "Redimensionar biblioteca y visor"} orientation="vertical" value={widths.left} min={PANEL_MIN.left} max={widths.left + widths.middle - PANEL_MIN.middle} onMove={(distance, start) => movePanelDivider(1, distance, start)}/>
          <Viewer item={selected} aspect={aspect} sessionId={session?.id} onOpenReferences={() => setExplorerOpen(true)} onAspectLoaded={setDetectedAspect} onDimensionsLoaded={setDimensions} detectedAspect={detectedAspect} dimensions={dimensions} viewMode={viewMode} onSetViewMode={setViewMode} activeVideoUrl={activeVideoUrl} activeJob={activeJob} videoLoadError={videoLoadError} onRetryImport={handleRetryImport} retryingJobId={retryingJobId}/>
          <WorkspaceSeparator className="pv3-panel-separator pv3-panel-separator-second" label={aspect === "9:16" ? "Redimensionar inspector y visor" : "Redimensionar visor e inspector"} orientation="vertical" value={widths.middle} min={PANEL_MIN.middle} max={widths.middle + widths.right - PANEL_MIN.right} onMove={(distance, start) => movePanelDivider(2, distance, start)}/>
          <ShotInspector item={selected} references={selectedReferences} onRemoveReference={toggleReference} onOpenReferences={() => setExplorerOpen(true)} aspect={aspect} onAspect={setAspect} prompt={prompt} onPrompt={setPrompt} mode={mode} sessionId={session?.id} models={models} jobs={jobs} onEstimate={requestPreflight} onConfigChange={() => { setEstimate(undefined); setRealEstimate(undefined); setEstimateError(""); setRealJobError(""); setSaveShotMessage(""); setSaveShotError(""); }} config={inspectorConfig} onConfig={setInspectorConfig} assetAvailability={assetAvailability} recoveredFiles={recoveredFiles} fileChoices={fileChoices} onChooseRecoveredFile={chooseRecoveredFile} estimate={estimate} realEstimate={realEstimate} estimateError={estimateError} estimating={estimating} onSaveShot={handleSaveShot} savingShot={savingShot} saveShotMessage={saveShotMessage} saveShotError={saveShotError} sessionMode={session?.mode} loadedShotId={loadedShotId} narrativeOriginEnabled={Boolean(adaptationHandoff)} narrativeOriginWorkLinked={Boolean(adaptationHandoff?.editorialWorkId)} narrativeOriginOptions={narrativeOriginChoices} narrativeOriginNodeId={narrativeOriginNodeId} onNarrativeOriginNodeId={setNarrativeOriginNodeId} narrativeOriginLoading={narrativeOriginLoading} narrativeOriginError={narrativeOriginError} onOpenGenerateModal={() => setConfirmingGenerate(true)} generatingVideo={generatingVideo} generateVideoError={generateVideoError} onOpenRealGenerateModal={() => setConfirmingRealGenerate(true)} submittingRealJob={submittingRealJob} realJobError={realJobError}/>
        </div>
        <section className={`pv3-results ${resultsOpen ? "is-open" : ""}`} aria-label="Shots y resultados" style={resultsOpen ? { height: Math.min(layouts[aspect].resultsHeight, resultHeightLimit(workspaceHeight)) } : undefined}>
          {resultsOpen && <WorkspaceSeparator className="pv3-results-separator" label="Redimensionar altura de shots y resultados" orientation="horizontal" value={Math.min(layouts[aspect].resultsHeight, resultHeightLimit(workspaceHeight))} min={107} max={resultHeightLimit(workspaceHeight)} onMove={moveResultsDivider}/>}
          <div className="pv3-results-head"><div><strong>Shots y resultados</strong><span>{mode === "DEMO" ? "Composición · DEMO" : `${session?.mode === "READ_WRITE" ? "Edición" : "Lectura"} · ${existingShots.length} shots · ${jobs.length} jobs`}</span></div><button type="button" onClick={toggleResults} aria-expanded={resultsOpen}>{resultsOpen ? "Contraer" : "Abrir"}</button></div>{resultsOpen && (
            <div className="pv3-results-content">
              <div className="pv3-shots-strip" aria-label="Lista de shots guardados">
                {existingShots.length === 0 ? (
                  <div className="pv3-shot-tile">
                    <span>＋</span>
                    <strong>{mode === "DEMO" ? "Shot de ejemplo" : "Sin shots guardados"}</strong>
                    <small>{mode === "DEMO" ? "Sin guardar · DEMO" : session?.mode === "READ_WRITE" ? "Configura una toma y pulsa “Guardar shot”" : "Proyecto en solo lectura"}</small>
                  </div>
                ) : (
                  existingShots.map(s => {
                    const shotAsset = resources.find(r => r.id === s.referenceAssetId);
                    const isCurrent = loadedShotId === s.shotId;
                    return (
                      <div className={`pv3-shot-card ${isCurrent ? "is-current-shot" : ""}`} key={s.shotId} data-shotid={s.shotId}>
                        <div className="pv3-shot-card-thumb">
                          {shotAsset ? <Thumb item={shotAsset} sessionId={session?.id} lazy={false}/> : <div className="pv3-thumb-placeholder">{s.referenceAssetId.slice(0, 6)}</div>}
                          <span className="pv3-thumb-badge">{s.aspectRatio}</span>
                        </div>
                        <div className="pv3-shot-card-info">
                          <strong>{s.name || shotAsset?.name || `Shot ${s.shotId.slice(0, 8)}`}</strong>
                          <p title={s.prompt}>{s.prompt.slice(0, 50)}{s.prompt.length > 50 ? "…" : ""}</p>
                          <small>{s.durationSeconds ? `${s.durationSeconds}s` : "4s"}{s.modelId ? ` · ${s.modelId.split("-")[0]}` : ""}{s.adaptationLink ? ` · Obra: ${s.adaptationLink.workTitle}` : ""}</small>{s.adaptationLink?.narrativeOrigin && <small>Origen: {s.adaptationLink.narrativeOrigin.label}</small>}
                        </div>
                        <button type="button" className="pv3-load-shot-btn" onClick={() => handleLoadShot(s)} title="Cargar configuración en el inspector">
                          {isCurrent ? "Activo" : "Cargar"}
                        </button>
                      </div>
                    );
                  })
                )}
              </div>
              <div className="pv3-jobs-strip" aria-label="Resultados y jobs de video">
                {jobs.length === 0 ? (
                  <div className="pv3-result-empty">
                    <span>▣</span>
                    <strong>{mode === "DEMO" ? "Sin resultados generados" : "Sin jobs de video"}</strong>
                    <small>{mode === "DEMO" ? "Este prototipo no ejecuta generaciones." : "Genera un shot guardado para ver los resultados."}</small>
                  </div>
                ) : (
                  jobs.map(job => {
                    const isPlaying = activeJob?.jobId === job.jobId && viewMode === "VIDEO";
                    return (
                      <div className={`pv3-job-card ${isPlaying ? "is-playing" : ""}`} key={job.jobId} data-jobid={job.jobId}>
                        <div className="pv3-job-card-icon">▶</div>
                        <div className="pv3-job-card-info">
                          <strong>{job.modelId || "Video"}</strong>
                          <span className={`pv3-job-status status-${job.status.toLowerCase()}`}>
                            {job.status === "COMPLETED_PENDING_IMPORT" ? "Pendiente de importar" : job.status}
                          </span>
                          <small>{job.executionKind === "SIMULATION" ? "Simulación" : "EvoLink"} · {new Date(job.createdAt).toLocaleTimeString("es-MX", { hour: "2-digit", minute: "2-digit" })}</small>
                        </div>
                        {job.status === "SUCCEEDED" && (
                          <button
                            type="button"
                            className="pv3-play-job-btn"
                            onClick={() => handlePlayJob(job)}
                            title="Reproducir video en el visor central"
                          >
                            {isPlaying ? "En visor" : "Reproducir"}
                          </button>
                        )}
                        {job.status === "COMPLETED_PENDING_IMPORT" && (
                          <button
                            type="button"
                            className="pv3-play-job-btn pv3-retry-import-btn"
                            disabled={retryingJobId === job.jobId}
                            onClick={() => handleRetryImport(job)}
                            title="Reintentar descarga e importación del MP4"
                          >
                            {retryingJobId === job.jobId ? "Importando…" : "Importar"}
                          </button>
                        )}
                      </div>
                    );
                  })
                )}
              </div>
            </div>
          )}
        </section>
      </div></main>{explorerOpen && <ReferenceExplorer items={resources} selectedId={selectedId} references={references} onToggle={toggleReference} onReplace={replaceReference} onClose={() => setExplorerOpen(false)} sessionId={session?.id} mode={mode} model={referenceModel} recoveredFiles={recoveredFiles}/>}
    <span className="sr-only" aria-live="polite">Formato original del recurso detectado: {detectedAspect}</span>
    {exitAfterStorageFailure && <div className="pv3-explorer-backdrop"><section className="pv3-explorer pv3-storage-dialog" role="dialog" aria-modal="true" aria-labelledby="pv3-storage-title"><div className="pv3-panel-head"><div><span className="pv3-kicker">BORRADOR LOCAL</span><h2 id="pv3-storage-title">No se pudo guardar el borrador</h2></div></div><p>El navegador rechazó el almacenamiento local. Si sales ahora, se perderán los cambios pendientes que no se hayan guardado.</p><div className="pv3-explorer-foot"><button type="button" className="pv3-secondary" onClick={() => setExitAfterStorageFailure(null)}>Volver al workspace</button><button type="button" className="pv3-primary-small" onClick={() => { const action = exitAfterStorageFailure; setExitAfterStorageFailure(null); if (action) void leaveProject(action, true); }}>Salir y descartar cambios no guardados</button></div></section></div>}
    {pendingLoadShot && <div className="pv3-explorer-backdrop"><section className="pv3-explorer pv3-storage-dialog" role="dialog" aria-modal="true" aria-labelledby="pv3-load-shot-title"><div className="pv3-panel-head"><div><span className="pv3-kicker">CARGAR SHOT GUARDADO</span><h2 id="pv3-load-shot-title">¿Reemplazar borrador actual?</h2></div></div><p>Tienes cambios locales sin guardar en el inspector. Si cargas el shot {pendingLoadShot.name || pendingLoadShot.shotId.slice(0, 8)}, se sobreescribirá la configuración actual.</p><div className="pv3-explorer-foot"><button type="button" className="pv3-secondary" onClick={() => setPendingLoadShot(null)}>Cancelar</button><button type="button" className="pv3-primary-small" onClick={() => { const shot = pendingLoadShot; setPendingLoadShot(null); applyShot(shot); }}>Cargar y reemplazar</button></div></section></div>}
    {confirmingGenerate && loadedShotId && (
      <ConfirmGenerationModal
        shotName={existingShots.find(s => s.shotId === loadedShotId)?.name || `Shot ${loadedShotId.slice(0, 8)}`}
        shotId={loadedShotId}
        modelName={referenceModel?.name || referenceModel?.id || "Modelo"}
        modelId={referenceModel?.id || ""}
        aspectRatio={aspect}
        duration={duration}
        quality={quality}
        audio={audio}
        estimate={estimate}
        onConfirm={handleExecuteGeneration}
        onCancel={() => setConfirmingGenerate(false)}
        generating={generatingVideo}
      />
    )}
    {confirmingRealGenerate && loadedShotId && realEstimate && (
      <ConfirmRealGenerationModal
        shotName={existingShots.find(s => s.shotId === loadedShotId)?.name || `Shot ${loadedShotId.slice(0, 8)}`}
        shotId={loadedShotId}
        modelName={referenceModel?.name || referenceModel?.id || "Modelo"}
        modelId={referenceModel?.id || ""}
        initialFrameName={selected?.name || "Sin fotograma"}
        initialFrameId={selected?.id || ""}
        references={selectedReferences.map(r => ({ id: r.id, name: r.name }))}
        aspectRatio={aspect}
        duration={duration}
        quality={quality}
        audio={audio}
        estimate={realEstimate}
        onConfirm={handleExecuteRealGeneration}
        onCancel={() => { if (!submittingRealJob) setConfirmingRealGenerate(false); }}
        submitting={submittingRealJob}
      />
    )}
  </div>;
}

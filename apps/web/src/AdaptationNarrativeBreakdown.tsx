import { useEffect, useMemo, useState } from "react";
import type { Episode, Mode, Scene, SceneScreenplay, ScreenplayBlock, SourceDocument, VertoriaApi, WritingCollection } from "./api.js";
import "./adaptation-narrative.css";

type Props = { sessionId: string; mode: Mode; api: VertoriaApi; workId: string; workTitle: string; strategyId: string; projectId: string; editorialWorkId?: string; onBack: () => void };
const unitLabel = (node: WritingCollection["nodes"][number], sources: SourceDocument[]) => {
  const source = node.sourceDocumentId ? sources.find((item) => item.sourceId === node.sourceDocumentId) : undefined;
  if (source?.provenance?.kind === "LEGACY_CANON_CHAPTER") {
    const state = source.provenance.activeCanon ? `${source.provenance.legacyStatus} · ${source.provenance.legacyCanonStatus} · canon activo` : `${source.provenance.legacyStatus} · ${source.provenance.legacyCanonStatus} · no activo en canon`;
    return `${node.unitType ?? "CHAPTER"} · ${source.provenance.legacyChapterId} · ${state}`;
  }
  return `${node.unitType ?? (node.kind === "GROUP" ? "FOLDER" : "DOCUMENT")} · ${node.title}`;
};

export function AdaptationNarrativeBreakdown({ sessionId, mode, api, workId, workTitle, strategyId, projectId, editorialWorkId, onBack }: Props) {
  const [collection, setCollection] = useState<WritingCollection>();
  const [sources, setSources] = useState<SourceDocument[]>([]);
  const [episode, setEpisode] = useState<Episode>();
  const [scenes, setScenes] = useState<Scene[]>([]);
  const [number, setNumber] = useState("1");
  const [title, setTitle] = useState("");
  const [synopsis, setSynopsis] = useState("");
  const [sourceIds, setSourceIds] = useState<string[]>([]);
  const [sceneDraft, setSceneDraft] = useState({ title: "", summary: "", purpose: "", origin: "" });
  const [scriptSceneId, setScriptSceneId] = useState<string>();
  const [scriptDraft, setScriptDraft] = useState<SceneScreenplay>();
  const [scriptError, setScriptError] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const readonly = mode !== "READ_WRITE";
  const nodes = useMemo(() => (collection?.nodes ?? []).filter((node) => node.workId === editorialWorkId).sort((a, b) => a.order - b.order || a.title.localeCompare(b.title)), [collection, editorialWorkId]);
  const scriptScene = scenes.find((item) => item.id === scriptSceneId);
  const canEditScript = !readonly && episode?.status === "DRAFT";
  const storedScript = scriptScene?.screenplay ?? emptyScreenplay();
  const scriptDirty = Boolean(scriptScene && scriptDraft && JSON.stringify(scriptDraft) !== JSON.stringify(storedScript));

  useEffect(() => {
    let live = true;
    Promise.all([api.getWritingCollection(sessionId), api.listProductionEpisodes(sessionId), api.listSources(sessionId)]).then(async ([loaded, episodes, sourceList]) => {
      if (!live) return;
      setCollection(loaded);
      setSources(sourceList);
      const existing = episodes.find((item) => item.adaptationBreakdown?.link.workId === workId && item.adaptationBreakdown.link.strategyId === strategyId);
      if (existing) {
        setEpisode(existing); setNumber(String(existing.adaptationBreakdown?.episodeNumber ?? 1)); setTitle(existing.title ?? ""); setSynopsis(existing.description ?? ""); setSourceIds(existing.adaptationBreakdown?.sourceNodeIds ?? []);
        setScenes(await api.listProductionScenes(sessionId, existing.id));
      }
    }).catch((e: unknown) => { if (live) setError(errorOf(e)); });
    return () => { live = false; };
  }, [api, sessionId, workId, strategyId]);

  async function createEpisode() {
    if (!editorialWorkId || !sourceIds.length || !title.trim()) return;
    setBusy(true); setError("");
    try {
      const episodes = await api.listProductionEpisodes(sessionId);
      const used = new Set(episodes.map((item) => item.code));
      let suffix = 1; while (used.has(`ADAPT_${String(suffix).padStart(2, "0")}`)) suffix++;
      const created = await api.createProductionEpisode(sessionId, { code: `ADAPT_${String(suffix).padStart(2, "0")}`, title: title.trim(), description: synopsis.trim(), adaptationBreakdown: { link: { projectId, workId, strategyId, editorialWorkId }, episodeNumber: Math.max(1, Number(number) || 1), sourceNodeIds: [...sourceIds] } });
      setEpisode(created);
    } catch (e) { setError(errorOf(e)); } finally { setBusy(false); }
  }

  async function saveEpisode() {
    if (!episode?.adaptationBreakdown) return;
    setBusy(true); setError("");
    try { const saved = await api.updateProductionEpisode(sessionId, episode, { title: title.trim(), description: synopsis.trim(), adaptationBreakdown: { ...episode.adaptationBreakdown, episodeNumber: Math.max(1, Number(number) || 1), sourceNodeIds: [...sourceIds] } }); setEpisode(saved); }
    catch (e) { setError(errorOf(e)); } finally { setBusy(false); }
  }

  async function addScene() {
    if (!episode || !sceneDraft.title.trim() || !sceneDraft.summary.trim()) return;
    setBusy(true); setError("");
    try {
      const used = new Set(scenes.map((item) => item.code)); let suffix = scenes.length + 1; while (used.has(`SC${String(suffix).padStart(2, "0")}`)) suffix++;
      const created = await api.createProductionScene(sessionId, episode.id, { code: `SC${String(suffix).padStart(2, "0")}`, title: sceneDraft.title.trim(), description: sceneDraft.summary.trim(), order: scenes.length, dramaticPurpose: sceneDraft.purpose.trim(), narrativeOriginNodeId: sceneDraft.origin || null });
      setScenes((items) => [...items, created].sort((a, b) => a.order - b.order)); setSceneDraft({ title: "", summary: "", purpose: "", origin: "" });
    } catch (e) { setError(errorOf(e)); } finally { setBusy(false); }
  }

  async function saveScene(scene: Scene) {
    setBusy(true); setError("");
    try { const saved = await api.updateProductionScene(sessionId, scene, { title: scene.title ?? "", description: scene.description ?? "", dramaticPurpose: scene.dramaticPurpose ?? "", narrativeOriginNodeId: scene.narrativeOriginNodeId ?? null }); setScenes((items) => items.map((item) => item.id === saved.id ? saved : item)); }
    catch (e) { setError(errorOf(e)); } finally { setBusy(false); }
  }

  function openScript(scene: Scene) {
    if (scriptDirty) { setScriptError("Guarda el guion antes de cambiar de escena."); return; }
    setScriptSceneId(scene.id);
    setScriptDraft(cloneScreenplay(scene.screenplay ?? emptyScreenplay()));
    setScriptError("");
  }

  function closeScript() {
    if (scriptDirty) { setScriptError("Guarda el guion antes de cerrarlo."); return; }
    setScriptSceneId(undefined);
    setScriptDraft(undefined);
    setScriptError("");
  }

  function updateScreenplay(patch: Partial<SceneScreenplay>) {
    setScriptDraft((current) => current ? { ...current, ...patch } : current);
    setScriptError("");
  }

  async function saveScreenplay() {
    if (!scriptScene || !scriptDraft || !canEditScript || !scriptDraft.heading.trim()) return;
    setBusy(true); setScriptError("");
    try {
      const saved = await api.updateProductionScene(sessionId, scriptScene, { screenplay: scriptDraft });
      setScenes((items) => items.map((item) => item.id === saved.id ? saved : item));
      setScriptDraft(cloneScreenplay(saved.screenplay ?? scriptDraft));
    } catch (e) { setScriptError(errorOf(e)); } finally { setBusy(false); }
  }

  function addScriptBlock(type: ScreenplayBlock["type"]) {
    if (!scriptDraft || !canEditScript || scriptDraft.blocks.length >= 200) return;
    updateScreenplay({ blocks: [...scriptDraft.blocks, { type, text: "" }] });
  }

  function updateScriptBlock(index: number, patch: Partial<ScreenplayBlock>) {
    if (!scriptDraft || !canEditScript) return;
    updateScreenplay({ blocks: scriptDraft.blocks.map((block, current) => current === index ? { ...block, ...patch } : block) });
  }

  if (!editorialWorkId) return <section className="content-view adaptation-workspace"><div className="page-heading"><div><h1>Desglose narrativo</h1><p className="subtitle">{workTitle}</p></div></div><div className="surface-card">Vincula primero una obra editorial en el selector “Obra editorial de origen” de Adaptación. No se elegirá una obra automáticamente.<p><button className="secondary-button" onClick={onBack}>Volver a Adaptación</button></p></div></section>;

  return <section className="content-view adaptation-workspace"><div className="page-heading"><div><div className="eyebrow">ADAPTACIÓN NARRATIVA · BORRADOR</div><h1>Desglose narrativo</h1><p className="subtitle">{workTitle} · Estrategia aprobada · {collection?.works.find((work) => work.id === editorialWorkId)?.title ?? "Obra editorial"}</p></div><button className="secondary-button" onClick={onBack}>Volver a Adaptación</button></div>
    {error && <div className="notice error" role="alert">{error}</div>}{readonly && <p className="readonly-note">Solo lectura: el desglose y sus escenas no se pueden modificar.</p>}
    {!episode ? <div className="surface-card strategy-section"><h2>Episodio piloto</h2><p className="readonly-note">Selecciona unidades de la obra vinculada. No se copia texto del documento. Las unidades aparecen desmarcadas; los borradores requieren selección expresa y no se promueven al canon.</p><div className="strategy-grid"><label>Número<input type="number" min="1" value={number} disabled={readonly} onChange={(e) => setNumber(e.target.value)} /></label><label>Título<input value={title} disabled={readonly} onChange={(e) => setTitle(e.target.value)} /></label><label>Sinopsis breve<textarea value={synopsis} disabled={readonly} onChange={(e) => setSynopsis(e.target.value)} /></label></div><fieldset disabled={readonly} className="adaptation-source-list"><legend>Unidades narrativas de origen</legend>{nodes.length ? nodes.map((node) => <label className="strategy-check" key={node.id} style={{ marginLeft: `${nodeDepth(node.id, nodes) * 14}px` }}><input type="checkbox" checked={sourceIds.includes(node.id)} onChange={(e) => setSourceIds((ids) => e.target.checked ? [...ids, node.id] : ids.filter((id) => id !== node.id))} />{unitLabel(node, sources)}</label>) : <p>No hay unidades en esta obra editorial.</p>}</fieldset><button className="primary-button compact" disabled={readonly || busy || !title.trim() || sourceIds.length === 0} onClick={() => void createEpisode()}>{busy ? "Guardando…" : "Crear episodio piloto"}</button></div> : <>
      <div className="surface-card strategy-section"><h2>Episodio {episode.adaptationBreakdown?.episodeNumber ?? 1}</h2><div className="strategy-grid"><label>Número<input type="number" min="1" value={number} disabled={readonly || episode.status !== "DRAFT"} onChange={(e) => setNumber(e.target.value)} /></label><label>Título<input value={title} disabled={readonly || episode.status !== "DRAFT"} onChange={(e) => setTitle(e.target.value)} /></label><label>Sinopsis breve<textarea value={synopsis} disabled={readonly || episode.status !== "DRAFT"} onChange={(e) => setSynopsis(e.target.value)} /></label></div><fieldset disabled={readonly || episode.status !== "DRAFT"} className="adaptation-source-list"><legend>Unidades de origen</legend>{nodes.map((node) => <label className="strategy-check" key={node.id} style={{ marginLeft: `${nodeDepth(node.id, nodes) * 14}px` }}><input type="checkbox" checked={sourceIds.includes(node.id)} onChange={(e) => setSourceIds((ids) => e.target.checked ? [...ids, node.id] : ids.filter((id) => id !== node.id))} />{unitLabel(node, sources)}</label>)}</fieldset>{!readonly && episode.status === "DRAFT" && <button className="secondary-button compact" disabled={busy || !title.trim() || !sourceIds.length} onClick={() => void saveEpisode()}>Guardar episodio</button>}</div>
      <div className="surface-card strategy-section"><h2>Escenas ({scenes.length})</h2>{scenes.map((scene) => <article className="adaptation-scene" key={scene.id}><label>Escena {scene.order + 1} · Título<input value={scene.title ?? ""} disabled={readonly || episode.status !== "DRAFT"} onChange={(e) => setScenes((items) => items.map((item) => item.id === scene.id ? { ...item, title: e.target.value } : item))} /></label><label>Resumen<textarea value={scene.description ?? ""} disabled={readonly || episode.status !== "DRAFT"} onChange={(e) => setScenes((items) => items.map((item) => item.id === scene.id ? { ...item, description: e.target.value } : item))} /></label><label>Propósito dramático<textarea value={scene.dramaticPurpose ?? ""} disabled={readonly || episode.status !== "DRAFT"} onChange={(e) => setScenes((items) => items.map((item) => item.id === scene.id ? { ...item, dramaticPurpose: e.target.value } : item))} /></label><label>Origen narrativo<select value={scene.narrativeOriginNodeId ?? ""} disabled={readonly || episode.status !== "DRAFT"} onChange={(e) => setScenes((items) => items.map((item) => item.id === scene.id ? { ...item, narrativeOriginNodeId: e.target.value || null } : item))}><option value="">Sin asignar</option>{sourceIds.map((id) => nodes.find((node) => node.id === id)).filter((node): node is NonNullable<typeof node> => Boolean(node)).map((node) => <option key={node.id} value={node.id}>{node.title}</option>)}</select></label><div className="adaptation-scene-actions">{!readonly && episode.status === "DRAFT" && <button className="secondary-button compact" disabled={busy} onClick={() => void saveScene(scene)}>Guardar escena</button>}<button type="button" className={scene.screenplay ? "primary-button compact" : "secondary-button compact"} disabled={busy || (scriptDirty && scriptSceneId !== scene.id) || (!canEditScript && !scene.screenplay)} onClick={() => openScript(scene)}>{scene.screenplay ? "Abrir guion" : "Escribir guion"}</button></div>
        {scriptSceneId === scene.id && scriptDraft && <section className="adaptation-screenplay" aria-label={`Guion de ${scene.code}`}><div className="adaptation-screenplay-heading"><div><span className="eyebrow">GUION DE ESCENA</span><h3>{scene.code} · {scene.title || "Sin título"}</h3></div><button type="button" className="secondary-button compact" onClick={closeScript}>Cerrar guion</button></div>{scene.narrativeOriginNodeId && <p className="adaptation-screenplay-origin">Origen: {nodes.find((node) => node.id === scene.narrativeOriginNodeId)?.title ?? "Unidad narrativa vinculada"}</p>}<label>Encabezado de escena<input aria-label="Encabezado de escena" maxLength={240} value={scriptDraft.heading} disabled={!canEditScript} onChange={(e) => updateScreenplay({ heading: e.target.value })} placeholder="INT. LUGAR — DÍA" /></label><label>Duración estimada (segundos)<input aria-label="Duración estimada (segundos)" type="number" min="0" max="86400" step="1" value={scriptDraft.estimatedDurationSeconds ?? ""} disabled={!canEditScript} onChange={(e) => updateScreenplay({ estimatedDurationSeconds: e.target.value === "" ? null : Number(e.target.value) })} /></label>{scriptDraft.blocks.map((block, index) => <div className="adaptation-screenplay-block" key={index}><label>Tipo<select aria-label={`Tipo de bloque ${index + 1}`} value={block.type} disabled={!canEditScript} onChange={(e) => updateScriptBlock(index, { type: e.target.value as ScreenplayBlock["type"] })}><option value="ACTION">Acción</option><option value="CHARACTER">Personaje</option><option value="DIALOGUE">Diálogo</option><option value="PARENTHETICAL">Acotación</option></select></label><label>{blockLabel(block.type)}{block.type === "CHARACTER" ? <input aria-label={`${blockLabel(block.type)} ${index + 1}`} maxLength={160} value={block.text} disabled={!canEditScript} onChange={(e) => updateScriptBlock(index, { text: e.target.value })} /> : <textarea aria-label={`${blockLabel(block.type)} ${index + 1}`} maxLength={10_000} value={block.text} disabled={!canEditScript} onChange={(e) => updateScriptBlock(index, { text: e.target.value })} />}</label>{canEditScript && <button type="button" className="secondary-button compact" disabled={busy} onClick={() => updateScreenplay({ blocks: scriptDraft.blocks.filter((_, current) => current !== index) })}>Quitar bloque</button>}</div>)}{canEditScript && <div className="adaptation-screenplay-add" aria-label="Añadir elementos al guion">{([ ["ACTION", "+ Acción"], ["CHARACTER", "+ Personaje"], ["DIALOGUE", "+ Diálogo"], ["PARENTHETICAL", "+ Acotación"] ] as const).map(([type, label]) => <button key={type} type="button" className="secondary-button compact" disabled={busy || scriptDraft.blocks.length >= 200} onClick={() => addScriptBlock(type)}>{label}</button>)}</div>}{scriptError && <div role="alert" className="notice error">{scriptError}</div>}{canEditScript && <div className="adaptation-screenplay-save"><span role="status">{scriptDirty ? "Cambios sin guardar" : scene.screenplay ? "Guion guardado" : "Borrador nuevo"}</span><button type="button" className="primary-button" disabled={busy || !scriptDirty || !scriptDraft.heading.trim()} onClick={() => void saveScreenplay()}>{busy ? "Guardando…" : "Guardar guion"}</button></div>}</section>}
      </article>)}
        {!readonly && episode.status === "DRAFT" && <div className="adaptation-scene"><h3>Añadir escena</h3><label>Título<input value={sceneDraft.title} onChange={(e) => setSceneDraft((d) => ({ ...d, title: e.target.value }))} /></label><label>Resumen<textarea value={sceneDraft.summary} onChange={(e) => setSceneDraft((d) => ({ ...d, summary: e.target.value }))} /></label><label>Propósito dramático<textarea value={sceneDraft.purpose} onChange={(e) => setSceneDraft((d) => ({ ...d, purpose: e.target.value }))} /></label><label>Origen narrativo opcional<select value={sceneDraft.origin} onChange={(e) => setSceneDraft((d) => ({ ...d, origin: e.target.value }))}><option value="">Sin asignar</option>{sourceIds.map((id) => nodes.find((node) => node.id === id)).filter((node): node is NonNullable<typeof node> => Boolean(node)).map((node) => <option key={node.id} value={node.id}>{node.title}</option>)}</select></label><button className="primary-button compact" disabled={busy || !sceneDraft.title.trim() || !sceneDraft.summary.trim()} onClick={() => void addScene()}>Añadir escena</button></div>}
      </div></>}
  </section>;
}

function nodeDepth(id: string, nodes: WritingCollection["nodes"]): number { let depth = 0; let current = nodes.find((node) => node.id === id); while (current?.parentId) { depth++; current = nodes.find((node) => node.id === current!.parentId); if (depth > 12) break; } return depth; }
function emptyScreenplay(): SceneScreenplay { return { heading: "", blocks: [], estimatedDurationSeconds: null }; }
function cloneScreenplay(value: SceneScreenplay): SceneScreenplay { return { ...value, blocks: value.blocks.map((block) => ({ ...block })) }; }
function blockLabel(type: ScreenplayBlock["type"]): string { return type === "ACTION" ? "Acción" : type === "CHARACTER" ? "Personaje" : type === "DIALOGUE" ? "Diálogo" : "Acotación"; }
function errorOf(error: unknown): string { return error instanceof Error ? error.message : "No se pudo guardar el desglose."; }

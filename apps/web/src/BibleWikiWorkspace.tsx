import { lazy, Suspense, useEffect, useMemo, useState } from "react";
import { vertoriaApi, type Mode, type NarrativeIdentityView, type NarrativeRelationshipSummary, type ProjectBible } from "./api.js";
import type { RelationshipTypeDefinition } from "../../../packages/core/src/domain/narrative-identities.js";
import { BibleWikiRelationshipGraph, RelationshipHistoryPanel, type RelationshipHistoryView } from "./BibleWikiRelationshipGraph.js";
const BibleWikiFamilyTree = lazy(() => import("./BibleWikiFamilyTree.js").then((module) => ({ default: module.BibleWikiFamilyTree })));
const BibleWikiTimeline = lazy(() => import("./BibleWikiTimeline.js").then((module) => ({ default: module.BibleWikiTimeline })));
import "./bible-wiki.css";

type BibleNote = ProjectBible["notes"]["notes"][number];
type WikiPane = "IDENTITIES" | "TIMELINE";
type Props = { sessionId: string; stableProjectId: string; mode: Mode; bible: ProjectBible["bible"]; notes: BibleNote[]; onRefresh: () => Promise<void>; onManageIdentity: () => void };
const kindName = (identity: NarrativeIdentityView) => identity.type === "CUSTOM" ? identity.customTypeLabel ?? "Tipo personalizado" : ({ CHARACTER: "Personaje", LOCATION: "Lugar", ORGANIZATION: "Organización", CREATURE: "Criatura", OBJECT: "Objeto", FAMILY_HOUSE: "Familia / casa", POWER_ABILITY: "Poder / habilidad", UNKNOWN: "Sin clasificar" } as Record<string, string>)[identity.type] ?? identity.type;
const statusName = (status: string) => ({ DRAFT: "Borrador", SUGGESTED: "Sugerida", REVIEWED: "Revisada", ACCEPTED_EDITORIALLY: "Aceptada editorialmente", REJECTED: "Rechazada", CONFLICTING: "En conflicto" } as Record<string, string>)[status] ?? status;
const errorText = (error: unknown) => error instanceof Error ? error.message : "No se pudieron cargar las identidades.";

function WikiViewSelector({ value, onChange }: { value: WikiPane; onChange: (value: WikiPane) => void }) {
  return <label className="bible-wiki-view-select"><span>Vista:</span><select className="studio-form-control" aria-label="Vista de Biblia Wiki" value={value} onChange={(event) => onChange(event.target.value as WikiPane)}><option value="IDENTITIES">Identidades</option><option value="TIMELINE">Cronología narrativa</option></select></label>;
}

export function BibleWikiWorkspace({ sessionId, stableProjectId, mode, bible, notes, onRefresh, onManageIdentity }: Props) {
  const selectionKey = `vertoria-bible-wiki-selection:${stableProjectId}`;
  const [identities, setIdentities] = useState<NarrativeIdentityView[]>([]);
  const [types, setTypes] = useState<RelationshipTypeDefinition[]>([]);
  const [relationships, setRelationships] = useState<NarrativeRelationshipSummary[]>([]);
  const [selectedId, setSelectedId] = useState(() => sessionStorage.getItem(selectionKey) ?? "");
  const [query, setQuery] = useState("");
  const [kindFilter, setKindFilter] = useState("ALL");
  const [loading, setLoading] = useState(true);
  const [relationsLoading, setRelationsLoading] = useState(false);
  const [error, setError] = useState("");
  const [relationsError, setRelationsError] = useState("");
  const [retryVersion, setRetryVersion] = useState(0);
  const [sectionTitle, setSectionTitle] = useState("");
  const [sectionText, setSectionText] = useState("");
  const [editingSectionId, setEditingSectionId] = useState("");
  const [sectionBusy, setSectionBusy] = useState(false);
  const [sectionMessage, setSectionMessage] = useState("");
  const [sectionError, setSectionError] = useState("");
  const [workspaceView, setWorkspaceView] = useState<"FICHA" | "GRAFO" | "ARBOL">("FICHA");
  const [graphHistory, setGraphHistory] = useState<string[]>([]);
  const [selectedRelationshipId, setSelectedRelationshipId] = useState("");
  const [historyView, setHistoryView] = useState<RelationshipHistoryView | null>(null);
  const [wikiPane, setWikiPane] = useState<WikiPane>("IDENTITIES");

  useEffect(() => {
    let live = true;
    setLoading(true);
    setError("");
    setIdentities([]);
    setTypes([]);
    setSelectedId("");
    setRelationships([]);
    setWorkspaceView("FICHA");
    setGraphHistory([]);
    setSelectedRelationshipId("");
    setHistoryView(null);
    Promise.all([vertoriaApi.listNarrativeIdentities(sessionId), vertoriaApi.listNarrativeRelationshipTypes(sessionId)])
      .then(([nextIdentities, nextTypes]) => {
        if (!live) return;
        setIdentities(nextIdentities);
        setTypes(nextTypes);
        const remembered = sessionStorage.getItem(selectionKey);
        const nextSelected = nextIdentities.some((identity) => identity.identityId === remembered) ? remembered! : nextIdentities[0]?.identityId ?? "";
        setSelectedId(nextSelected);
        if (nextSelected) sessionStorage.setItem(selectionKey, nextSelected);
        else sessionStorage.removeItem(selectionKey);
        setError("");
      })
      .catch((reason: unknown) => { if (live) setError(errorText(reason)); })
      .finally(() => { if (live) setLoading(false); });
    return () => { live = false; };
  }, [sessionId, selectionKey, retryVersion]);

  useEffect(() => {
    let live = true;
    if (!selectedId) { setRelationships([]); setRelationsError(""); return () => { live = false; }; }
    setRelationsLoading(true);
    vertoriaApi.listNarrativeRelationships(sessionId, selectedId)
      .then((items) => { if (live) { setRelationships(items); setRelationsError(""); } })
      .catch((reason: unknown) => { if (live) setRelationsError(errorText(reason)); })
      .finally(() => { if (live) setRelationsLoading(false); });
    return () => { live = false; };
  }, [sessionId, selectedId]);

  const kinds = useMemo(() => [...new Set(identities.map((identity) => `${identity.type}\u0000${identity.customTypeLabel ?? ""}`))], [identities]);
  const shown = useMemo(() => identities.filter((identity) => {
    const nameMatches = `${identity.primaryName} ${identity.aliases.join(" ")}`.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase());
    return nameMatches && (kindFilter === "ALL" || `${identity.type}\u0000${identity.customTypeLabel ?? ""}` === kindFilter);
  }), [identities, query, kindFilter]);
  const selected = identities.find((identity) => identity.identityId === selectedId);
  const identitySections = selected ? notes.filter((note) => note.scope === "ENTITY" && note.entityId === selected.identityId && note.editorialSection).sort((a,b) => a.editorialSection!.order-b.editorialSection!.order || a.createdAt.localeCompare(b.createdAt)) : [];
  const legacyRelatedNotes = selected ? notes.filter((note) => !note.editorialSection && ((note.scope === "ENTITY" && (note.entityId === selected.identityId || note.entityId === selected.legacyEntityId)) || (note.scope === "WORK" && Boolean(note.workId && selected.workIds.includes(note.workId) && (bible?.works ?? []).some(work => work.workId === note.workId))))) : [];
  function select(identityId: string) { setSelectedId(identityId); sessionStorage.setItem(selectionKey, identityId); setRelationsError(""); setWorkspaceView("FICHA"); setGraphHistory([]); setSelectedRelationshipId(""); setHistoryView(null); }
  function navigateGraph(identityId: string) { if (identityId === selectedId) return; setGraphHistory((history) => [...history, selectedId]); setSelectedId(identityId); sessionStorage.setItem(selectionKey, identityId); setRelationsError(""); setSelectedRelationshipId(""); setHistoryView(null); }
  function returnInGraph() { const previous = graphHistory.at(-1); if (!previous) return; setGraphHistory((history) => history.slice(0, -1)); setSelectedId(previous); sessionStorage.setItem(selectionKey, previous); setRelationsError(""); setSelectedRelationshipId(""); setHistoryView(null); }
  async function viewRelationshipHistory(relationshipId: string) {
    setHistoryView({ relationshipId, status: "loading" });
    try {
      const relationship = await vertoriaApi.getNarrativeRelationship(sessionId, relationshipId);
      setHistoryView((current) => current?.relationshipId === relationshipId ? { relationshipId, status: "loaded", relationship } : current);
    } catch (reason) {
      setHistoryView((current) => current?.relationshipId === relationshipId ? { relationshipId, status: "error", error: errorText(reason) } : current);
    }
  }
  async function saveSection() {
    if (!selected) return;
    const existing = identitySections.find(note => note.noteId === editingSectionId);
    setSectionBusy(true); setSectionError(""); setSectionMessage("");
    try {
      if (existing?.editorialSection) await vertoriaApi.updateBibleEditorialSection(sessionId, existing.noteId, { expectedRevision: existing.editorialSection.revision, title: sectionTitle.trim(), text: sectionText });
      else await vertoriaApi.createBibleNote(sessionId, { scope: "ENTITY", entityId: selected.identityId, sectionTitle: sectionTitle.trim(), sectionOrder: identitySections.length, text: sectionText });
      await onRefresh(); setEditingSectionId(""); setSectionTitle(""); setSectionText(""); setSectionMessage("Sección editorial guardada. No cambia el estado del Canon.");
    } catch (reason) { setSectionError(errorText(reason)); }
    finally { setSectionBusy(false); }
  }
  async function moveSection(note:BibleNote, delta:number) {
    const current=note.editorialSection; if(!current)return;
    setSectionBusy(true);setSectionError("");setSectionMessage("");
    try { const ordered=[...identitySections];const index=ordered.findIndex(item=>item.noteId===note.noteId);const target=index+delta;if(target<0||target>=ordered.length)return;[ordered[index],ordered[target]]=[ordered[target]!,ordered[index]!];await vertoriaApi.reorderBibleEditorialSections(sessionId,{entityId:selectedId,orderedNoteIds:ordered.map(item=>item.noteId),expectedRevisions:Object.fromEntries(ordered.map(item=>[item.noteId,item.editorialSection!.revision]))});await onRefresh();setSectionMessage("Orden de secciones actualizado."); }
    catch(reason){setSectionError(errorText(reason));} finally{setSectionBusy(false);}
  }
  const validWorks = new Map((bible?.works ?? []).map((work) => [work.workId, work]));
  const legacyEntry = selected && bible?.entityEntries.find((entry) => entry.entityId === selected.legacyEntityId || entry.entityId === selected.identityId);
  const identityById = new Map(identities.map((identity) => [identity.identityId, identity]));
  const typesById = new Map(types.map((type) => [type.relationshipTypeId, type]));

  return <div className="bible-wiki" aria-label="Wiki de identidades">
    {wikiPane === "TIMELINE" ? <Suspense fallback={<div className="surface-card"><p role="status">Cargando cronología…</p></div>}><BibleWikiTimeline sessionId={sessionId} mode={mode} identities={identities} works={(bible?.works??[]).map(work=>({workId:work.workId,title:work.title}))} selectedIdentityId={selectedId||undefined} viewSelector={<WikiViewSelector value={wikiPane} onChange={setWikiPane} />} onOpenIdentity={(id)=>{setWikiPane("IDENTITIES");select(id);}} /></Suspense> : <>
    <header className="bible-wiki-content-header"><div><h2>Identidades</h2><p>{identities.length} {identities.length === 1 ? "registro" : "registros"} en el proyecto · Los registros editoriales se muestran separados del Canon.</p></div><div className="bible-wiki-content-actions"><WikiViewSelector value={wikiPane} onChange={setWikiPane} />{mode === "READ_ONLY" ? <span className="readonly-note">Solo lectura</span> : <button type="button" className="secondary-button" onClick={onManageIdentity}>Administrar</button>}</div></header>
    {error && <div className="notice error" role="alert">{error}<button type="button" className="secondary-button" onClick={() => setRetryVersion((version) => version + 1)}>Reintentar</button></div>}
    {loading ? <div className="surface-card"><p role="status">Consultando identidades…</p></div> : identities.length === 0 ? <div className="surface-card"><div className="empty-state"><strong>No hay identidades registradas todavía.</strong><small>La Wiki muestra identidades existentes del proyecto. No crea registros ni extrae datos.</small></div>{mode === "READ_WRITE" && <button type="button" className="secondary-button" onClick={onManageIdentity}>Abrir administración de identidades</button>}</div> : <>
      <div className="surface-card bible-wiki-filters"><label>Buscar por nombre o alias<input className="studio-form-control" aria-label="Buscar identidades Wiki" value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Nombre o alias" /></label><label>Tipo<select className="studio-form-control" aria-label="Filtrar identidades Wiki por tipo" value={kindFilter} onChange={(event) => setKindFilter(event.target.value)}><option value="ALL">Todos los tipos</option>{kinds.map((kind) => { const [type, custom] = kind.split("\u0000"); const identity = identities.find((item) => item.type === type && (item.customTypeLabel ?? "") === custom)!; return <option key={kind} value={kind}>{kindName(identity)}</option>; })}</select></label></div>
      <div className="bible-wiki-layout"><nav className="surface-card bible-wiki-list" aria-label="Identidades disponibles">{shown.map((identity) => <button type="button" key={identity.identityId} className={`bible-wiki-identity ${selectedId === identity.identityId ? "is-selected" : ""}`} aria-current={selectedId === identity.identityId ? "true" : undefined} onClick={() => select(identity.identityId)}><strong>{identity.primaryName}</strong><span>{kindName(identity)}{identity.aliases.length ? ` · ${identity.aliases.join(", ")}` : ""}</span></button>)}{shown.length === 0 && <div className="empty-state"><strong>No hay coincidencias</strong><small>Prueba otro nombre, alias o tipo.</small></div>}</nav>
        <article className="surface-card bible-wiki-card" aria-label="Ficha Wiki">{selected ? <>
          <header className="bible-wiki-card-heading"><div><span className="eyebrow">{kindName(selected)}</span><h2>{selected.primaryName}</h2></div>{mode === "READ_WRITE" && <button type="button" className="secondary-button" onClick={onManageIdentity}>Abrir editor existente</button>}</header>
          <div className="bible-wiki-view-tabs" role="group" aria-label="Vista de la identidad"><button type="button" className={workspaceView === "FICHA" ? "is-active" : ""} aria-pressed={workspaceView === "FICHA"} onClick={() => setWorkspaceView("FICHA")}>Ficha</button><button type="button" className={workspaceView === "GRAFO" ? "is-active" : ""} aria-pressed={workspaceView === "GRAFO"} onClick={() => setWorkspaceView("GRAFO")}>Relaciones visuales</button><button type="button" className={workspaceView === "ARBOL" ? "is-active" : ""} aria-pressed={workspaceView === "ARBOL"} onClick={() => setWorkspaceView("ARBOL")}>Árbol familiar</button></div>
          {workspaceView === "GRAFO" ? <>
            <div className="bible-wiki-graph-toolbar">{graphHistory.length > 0 && <button type="button" className="secondary-button" onClick={returnInGraph}>Volver a {identityById.get(graphHistory.at(-1)!)?.primaryName ?? "identidad anterior"}</button>}<span>Centro actual: <strong>{selected.primaryName}</strong></span></div>
            {relationsError && <div className="notice error" role="alert">{relationsError}</div>}
            {relationsLoading ? <div className="surface-card"><p role="status">Cargando relaciones…</p></div> : <BibleWikiRelationshipGraph central={selected} identities={identities} relationships={relationships} types={types} selectedRelationshipId={selectedRelationshipId} onSelectNode={navigateGraph} onSelectRelationship={setSelectedRelationshipId} onViewHistory={viewRelationshipHistory} historyView={historyView} onCloseHistory={() => setHistoryView(null)} />}
          </> : workspaceView === "ARBOL" ? <>
            <div className="bible-wiki-graph-toolbar">{graphHistory.length > 0 && <button type="button" className="secondary-button" onClick={returnInGraph}>Volver a {identityById.get(graphHistory.at(-1)!)?.primaryName ?? "identidad anterior"}</button>}<span>Centro actual: <strong>{selected.primaryName}</strong></span></div>
            {relationsError && <div className="notice error" role="alert">{relationsError}</div>}
            {relationsLoading ? <div className="surface-card"><p role="status">Cargando relaciones…</p></div> : <Suspense fallback={<div className="surface-card"><p role="status">Cargando árbol genealógico…</p></div>}><BibleWikiFamilyTree central={selected} identities={identities} relationships={relationships} types={types} onSelectNode={navigateGraph} /></Suspense>}
          </> : <>
          <div className="bible-wiki-badges"><span>{statusName(selected.editorialStatus)}</span><span>{selected.origin === "EXTRACTED" ? "Procedencia: extracción" : selected.origin === "MANUAL" ? "Procedencia: manual" : selected.origin === "IMPORTED" ? "Procedencia: importada" : "Procedencia: sugerencia IA"}</span>{selected.legacyEntityId && <span>Entidad anterior vinculada</span>}</div>
          <dl className="bible-wiki-fields"><dt>Identificador estable</dt><dd><code>{selected.identityId}</code></dd><dt>Alias</dt><dd>{selected.aliases.length ? selected.aliases.join(", ") : "Sin alias registrados"}</dd><dt>Descripción</dt><dd>{selected.description?.trim() || "Sin descripción registrada"}</dd><dt>Obras asociadas</dt><dd>{selected.workIds.filter((id) => validWorks.has(id)).length ? selected.workIds.filter((id) => validWorks.has(id)).map((id) => validWorks.get(id)!.title ?? "Obra sin título confirmado").join(", ") : "Sin obra asociada en la Biblia actual"}</dd><dt>Procedencia registrada</dt><dd>{selected.provenance.length ? <ul>{selected.provenance.map((item, index) => <li key={`${index}:${item}`}>{item}</li>)}</ul> : "Sin detalle de procedencia"}</dd></dl>
          {legacyEntry && <section className="bible-wiki-section"><h3>Proyección de Biblia del proyecto</h3><p>Datos derivados de fuentes revisadas; se conservan en la vista “Biblia del proyecto”. No equivalen por sí solos a aprobación de Canon.</p><span>{legacyEntry.mentionCount} menciones · {legacyEntry.sourceIds.length} fuentes asociadas</span></section>}
          <section className="bible-wiki-section bible-wiki-editorial"><div className="bible-wiki-section-heading"><div><h3>Artículo editorial</h3><p>Contenido escrito por la persona autora. No equivale a evidencia ni aprobación de Canon.</p></div>{mode === "READ_WRITE" && !editingSectionId && <button type="button" className="secondary-button" onClick={() => { setEditingSectionId("new"); setSectionTitle(""); setSectionText(""); setSectionError(""); setSectionMessage(""); }}>Añadir sección</button>}</div>
            {sectionError && <div className="notice error" role="alert">{sectionError}</div>}{sectionMessage && <div className="notice success" role="status">{sectionMessage}</div>}
            {identitySections.length === 0 && !editingSectionId && <p className="readonly-note">Todavía no hay secciones editoriales para esta ficha.</p>}
            {identitySections.map((note,index) => <section className="bible-wiki-article-section" key={note.noteId}><div className="bible-wiki-article-heading"><h4>{note.editorialSection!.title}</h4><small>Redacción manual · Modificada {new Date(note.updatedAt).toLocaleString()}</small></div>{editingSectionId === note.noteId ? <div className="bible-wiki-section-editor"><label>Título<input className="studio-form-control" value={sectionTitle} maxLength={120} onChange={event=>setSectionTitle(event.target.value)} /></label><label>Contenido<textarea className="studio-form-control" rows={9} value={sectionText} maxLength={10000} onChange={event=>setSectionText(event.target.value)} /></label><div className="button-row"><button type="button" className="primary-button compact" disabled={sectionBusy||!sectionTitle.trim()||!sectionText.trim()} onClick={()=>void saveSection()}>{sectionBusy?"Guardando…":"Guardar sección"}</button><button type="button" className="secondary-button" onClick={()=>{setEditingSectionId("");setSectionError("");}}>Cancelar</button></div></div> : <><p className="bible-wiki-article-content">{note.text}</p>{mode === "READ_WRITE" && <div className="bible-wiki-section-actions"><button type="button" className="text-button" disabled={sectionBusy} onClick={()=>{setEditingSectionId(note.noteId);setSectionTitle(note.editorialSection!.title);setSectionText(note.text);setSectionError("");setSectionMessage("");}}>Editar sección</button><button type="button" className="text-button" aria-label={`Subir ${note.editorialSection!.title}`} disabled={sectionBusy||index===0} onClick={()=>void moveSection(note,-1)}>Subir</button><button type="button" className="text-button" aria-label={`Bajar ${note.editorialSection!.title}`} disabled={sectionBusy||index===identitySections.length-1} onClick={()=>void moveSection(note,1)}>Bajar</button></div>}</>}</section>)}
            {editingSectionId === "new" && <div className="bible-wiki-section-editor"><label>Título de sección<input className="studio-form-control" aria-label="Título de sección" value={sectionTitle} maxLength={120} onChange={event=>setSectionTitle(event.target.value)} placeholder="Título personalizado" /></label><label>Contenido editorial<textarea className="studio-form-control" aria-label="Contenido editorial" rows={9} value={sectionText} maxLength={10000} onChange={event=>setSectionText(event.target.value)} /></label><div className="button-row"><button type="button" className="primary-button compact" disabled={sectionBusy||!sectionTitle.trim()||!sectionText.trim()} onClick={()=>void saveSection()}>{sectionBusy?"Guardando…":"Guardar sección"}</button><button type="button" className="secondary-button" onClick={()=>{setEditingSectionId("");setSectionError("");}}>Cancelar</button></div></div>}
          </section>
          {legacyRelatedNotes.length > 0 && <section className="bible-wiki-section"><h3>Notas editoriales existentes</h3><p>Notas anteriores conservadas; no son hechos canónicos.</p>{legacyRelatedNotes.map((note) => <div className="bible-wiki-note" key={note.noteId}><p>{note.text}</p><small>{note.scope === "ENTITY" ? "Entidad" : validWorks.get(note.workId!)?.title ?? "Obra"}</small></div>)}</section>}
          <section className="bible-wiki-section"><h3>Relaciones registradas</h3>{relationsError && <div className="notice error" role="alert">{relationsError}</div>}{relationsLoading ? <p role="status">Cargando relaciones…</p> : relationships.length === 0 ? <p className="readonly-note">No hay relaciones registradas para esta identidad.</p> : <div className="bible-wiki-relations">{relationships.map((relationship) => { const type = typesById.get(relationship.relationshipTypeId); const others = relationship.participants.filter((participant) => participant.identityId !== selected.identityId); return <div className="bible-wiki-relation" key={relationship.relationshipId}><div className="bible-wiki-relation-title"><strong>{type?.name ?? "Tipo de relación no disponible"}{type?.status === "ARCHIVED" ? " · tipo archivado" : ""}</strong><span>{statusName(relationship.editorialStatus)}</span></div>{type?.description && <p>{type.description}</p>}{relationship.direction === "DIRECTED" && <p className="bible-wiki-direction">{relationship.participants.map((participant) => `${participant.role} (${identityById.get(participant.identityId)?.primaryName ?? participant.identityId})`).join(" → ")}</p>}{relationship.direction === "SYMMETRIC" && <p className="bible-wiki-direction">Relación simétrica · {relationship.participants.map((participant) => participant.identityId === selected.identityId ? `${participant.role} (${selected.primaryName})` : `${participant.role} (${identityById.get(participant.identityId)?.primaryName ?? participant.identityId})`).join(" · ")}</p>}{relationship.description && <p>{relationship.description}</p>}{relationship.period && <small>Temporalidad: {relationship.period.label ?? ([relationship.period.start, relationship.period.end].filter(Boolean).join(" – ") || "registrada")}</small>}<button type="button" className="text-button bible-wiki-history-trigger" aria-expanded={historyView?.relationshipId === relationship.relationshipId} onClick={() => historyView?.relationshipId === relationship.relationshipId ? setHistoryView(null) : void viewRelationshipHistory(relationship.relationshipId)}>{historyView?.relationshipId === relationship.relationshipId ? "Ocultar historial" : "Ver historial"}</button>{historyView?.relationshipId === relationship.relationshipId && <RelationshipHistoryPanel view={historyView} onClose={() => setHistoryView(null)} />}{others.map((participant) => { const target = identityById.get(participant.identityId); return target ? <button type="button" className="text-button" key={participant.identityId} onClick={() => select(target.identityId)}>Abrir ficha de {target.primaryName}</button> : <p key={participant.identityId} className="readonly-note">Identidad relacionada no disponible · <code>{participant.identityId}</code></p>; })}</div>; })}</div>}</section>
          </>}
        </> : <div className="empty-state"><strong>Selecciona una identidad</strong><small>Elige una ficha de la lista.</small></div>}</article>
      </div>
    </>}
  </>}
  </div>;
}

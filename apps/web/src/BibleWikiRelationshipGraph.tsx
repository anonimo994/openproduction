import type { CSSProperties } from "react";
import type { NarrativeRelationship, RelationshipTypeDefinition } from "../../../packages/core/src/domain/narrative-identities.js";
import type { NarrativeIdentityView, NarrativeRelationshipSummary } from "./api.js";
import { projectIdentityGraph } from "./bible-wiki-relationship-graph.js";

type Props = {
  central: NarrativeIdentityView;
  identities: NarrativeIdentityView[];
  relationships: NarrativeRelationshipSummary[];
  types: RelationshipTypeDefinition[];
  selectedRelationshipId: string;
  onSelectNode: (identityId: string) => void;
  onSelectRelationship: (relationshipId: string) => void;
  onViewHistory: (relationshipId: string) => void;
  historyView: RelationshipHistoryView | null;
  onCloseHistory: () => void;
};

export type RelationshipHistoryView = { relationshipId: string; status: "loading" | "error" | "loaded"; relationship?: NarrativeRelationship; error?: string };

const identityKind = (identity: NarrativeIdentityView | null) => !identity ? "Identidad no disponible" : identity.type === "CUSTOM" ? identity.customTypeLabel ?? "Tipo personalizado" : ({ CHARACTER: "Personaje", LOCATION: "Lugar", ORGANIZATION: "Organización", CREATURE: "Criatura", OBJECT: "Objeto", FAMILY_HOUSE: "Familia / casa", POWER_ABILITY: "Poder / habilidad", UNKNOWN: "Sin clasificar" } as Record<string, string>)[identity.type] ?? identity.type;
const relationshipStatus = (status: string) => ({ DRAFT: "Borrador", SUGGESTED: "Sugerida", REVIEWED: "Revisada", ACCEPTED_EDITORIALLY: "Aceptada editorialmente", REJECTED: "Rechazada", CONFLICTING: "En conflicto" } as Record<string, string>)[status] ?? status;

export function RelationshipHistoryPanel({ view, onClose }: { view: RelationshipHistoryView; onClose: () => void }) {
  if (view.status === "loading") return <section className="bible-wiki-relation-history" aria-label="Historial de la relación"><h4>Historial de la relación</h4><p role="status">Consultando revisiones…</p></section>;
  if (view.status === "error" || !view.relationship) return <section className="bible-wiki-relation-history" aria-label="Historial de la relación"><h4>Historial de la relación</h4><p role="alert">{view.error ?? "No se pudo consultar el historial."}</p><button type="button" className="text-button" onClick={onClose}>Volver al detalle vigente</button></section>;
  const relationship = view.relationship;
  const revisions = [...relationship.history].sort((a, b) => b.revision - a.revision);
  return <section className="bible-wiki-relation-history" aria-label="Historial de la relación"><h4>Historial de la relación</h4><p>Revisión vigente: {relationship.revision}. El registro conserva metadatos del cambio, no valores anteriores. El estado editorial y la procedencia que ves en la ficha corresponden a la relación actual y no representan una aprobación del Canon.</p>{revisions.length === 0 ? <p className="readonly-note">Esta relación no tiene revisiones registradas.</p> : <ol>{revisions.map((item) => <li key={item.revision}><strong>Revisión {item.revision}{item.revision === relationship.revision ? " · Actual" : " · Anterior"}</strong><span>{new Date(item.changedAt).toLocaleString()}</span><span>{item.actor === "USER" ? "Usuario" : item.actor}</span><p>{item.summary}</p></li>)}</ol>}{revisions.length > 0 && !revisions.some((item) => item.revision === relationship.revision) && <p className="readonly-note">La revisión vigente no figura entre las entradas del historial disponible; se muestra el contador actual sin inventar una entrada.</p>}<button type="button" className="text-button" onClick={onClose}>Volver al detalle vigente</button></section>;
}

export function BibleWikiRelationshipGraph({ central, identities, relationships, types, selectedRelationshipId, onSelectNode, onSelectRelationship, onViewHistory, historyView, onCloseHistory }: Props) {
  const graph = projectIdentityGraph(central, identities, relationships, types);
  const nodeById = new Map(graph.nodes.map((node) => [node.identityId, node]));
  const relationshipIds = new Set(graph.edges.map((edge) => edge.relationship.relationshipId));
  const visibleRelationships = graph.relationships.filter((relationship) => relationshipIds.has(relationship.relationshipId));
  const markerId = `wiki-arrow-${central.identityId.replace(/[^a-zA-Z0-9-]/g, "")}`;

  return <div className="bible-wiki-graph-view">
    <p className="bible-wiki-graph-intro">Conexiones registradas directamente para esta identidad. Cada línea representa un vínculo guardado; los datos editoriales no aprueban Canon.</p>
    <div className="bible-wiki-graph-canvas" role="group" aria-label={`Grafo de relaciones de ${central.primaryName}`}>
      <svg className="bible-wiki-graph-lines" viewBox="0 0 1000 640" aria-hidden="true" focusable="false">
        <defs><marker id={markerId} markerWidth="9" markerHeight="9" refX="7" refY="4.5" orient="auto" markerUnits="strokeWidth"><path d="M0,0 L9,4.5 L0,9 z" /></marker></defs>
        {graph.edges.map((edge) => {
          const from = nodeById.get(edge.fromIdentityId)!;
          const to = nodeById.get(edge.toIdentityId)!;
          const selected = edge.relationship.relationshipId === selectedRelationshipId;
          const label = edge.type?.name ?? `Tipo no disponible · ${edge.relationship.relationshipTypeId}`;
          const dx = to.x - from.x;
          const dy = to.y - from.y;
          const distance = Math.hypot(dx, dy) || 1;
          const startX = from.x + (dx / distance) * 72;
          const startY = from.y + (dy / distance) * 72;
          const endX = to.x - (dx / distance) * 92;
          const endY = to.y - (dy / distance) * 92;
          return <g key={edge.key} className={selected ? "is-selected" : ""}>
            <path d={`M ${startX} ${startY} Q ${edge.controlX} ${edge.controlY} ${endX} ${endY}`} markerEnd={edge.directed ? `url(#${markerId})` : undefined} />
            <text x={(from.x + 2 * edge.controlX + to.x) / 4} y={(from.y + 2 * edge.controlY + to.y) / 4 - 8}>{label}</text>
          </g>;
        })}
      </svg>
      {graph.nodes.map((node) => {
        const name = node.identity?.primaryName ?? `ID ${node.identityId}`;
        const style = { left: `${node.x / 10}%`, top: `${(node.y / 640) * 100}%` } as CSSProperties;
        return node.central ? <div key={node.identityId} className="bible-wiki-graph-node is-central" style={style} aria-current="true"><strong>{name}</strong><small>{identityKind(node.identity)} · centro</small></div> : node.identity ? <button key={node.identityId} type="button" className="bible-wiki-graph-node" style={style} aria-label={`Centrar grafo y abrir ficha de ${name}, ${identityKind(node.identity)}`} title={`${name} · ${identityKind(node.identity)}`} onClick={() => onSelectNode(node.identityId)}><strong>{name}</strong><small>{identityKind(node.identity)}</small></button> : <div key={node.identityId} className="bible-wiki-graph-node is-unavailable" style={style} aria-label={`Identidad relacionada no disponible: ${node.identityId}`}><strong>Identidad no disponible</strong><small>{node.identityId}</small></div>;
      })}
    </div>
    {visibleRelationships.length === 0 ? <p className="readonly-note">No hay relaciones registradas todavía. La identidad permanece en el centro y puedes continuar navegando por la lista Wiki.</p> : <section className="bible-wiki-graph-relations" aria-label="Relaciones del grafo"><h4>Relaciones registradas</h4>{visibleRelationships.map((relationship) => {
      const type = types.find((item) => item.relationshipTypeId === relationship.relationshipTypeId);
      const participants = relationship.participants.map((participant) => ({ ...participant, identity: identities.find((item) => item.identityId === participant.identityId) ?? (participant.identityId === central.identityId ? central : null) }));
      const directionLabel = relationship.direction === "DIRECTED" ? participants.map((participant) => `${participant.identity?.primaryName ?? participant.identityId} (${participant.role})`).join(" → ") : participants.map((participant) => `${participant.identity?.primaryName ?? participant.identityId} (${participant.role})`).join(" · ");
      return <article className={`bible-wiki-graph-relation ${selectedRelationshipId === relationship.relationshipId ? "is-selected" : ""}`} key={relationship.relationshipId}>
        <button type="button" className="bible-wiki-graph-edge-button" aria-pressed={selectedRelationshipId === relationship.relationshipId} onClick={() => onSelectRelationship(relationship.relationshipId)}>{type?.name ?? `Tipo no disponible · ${relationship.relationshipTypeId}`}{type?.status === "ARCHIVED" ? " · tipo archivado" : ""} · {relationship.direction === "DIRECTED" ? "Dirigida" : "Simétrica"} · {relationshipStatus(relationship.editorialStatus)}</button>
        <p>{directionLabel}</p>
        {type?.description && <small>Descripción del tipo: {type.description}</small>}
        {relationship.description && <p>{relationship.description}</p>}
        {relationship.period && <small>Etapa o periodo: {relationship.period.label ?? ([relationship.period.start, relationship.period.end].filter(Boolean).join(" – ") || "registrado")}</small>}
        {relationship.evidenceRefs.length > 0 && <small>Referencias de evidencia: {relationship.evidenceRefs.join(", ")}</small>}
        {type && type.directionality !== relationship.direction && <small className="bible-wiki-graph-warning">La dirección guardada en esta relación difiere de la dirección declarada por su tipo. Se muestra el registro sin reinterpretarlo.</small>}
        {participants.some((participant) => !participant.identity) && <small className="bible-wiki-graph-warning">Uno o más participantes no están disponibles en el catálogo de identidades.</small>}
        <button type="button" className="text-button bible-wiki-history-trigger" aria-expanded={historyView?.relationshipId === relationship.relationshipId} onClick={() => historyView?.relationshipId === relationship.relationshipId ? onCloseHistory() : onViewHistory(relationship.relationshipId)}>{historyView?.relationshipId === relationship.relationshipId ? "Ocultar historial" : "Ver historial"}</button>
        {historyView?.relationshipId === relationship.relationshipId && <RelationshipHistoryPanel view={historyView} onClose={onCloseHistory} />}
      </article>;
    })}</section>}
  </div>;
}

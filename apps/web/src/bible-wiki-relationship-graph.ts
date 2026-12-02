import type { RelationshipTypeDefinition } from "../../../packages/core/src/domain/narrative-identities.js";
import type { NarrativeIdentityView, NarrativeRelationshipSummary } from "./api.js";

export type WikiGraphNode = {
  identityId: string;
  identity: NarrativeIdentityView | null;
  x: number;
  y: number;
  central: boolean;
};

export type WikiGraphEdge = {
  relationship: NarrativeRelationshipSummary;
  type: RelationshipTypeDefinition | undefined;
  fromIdentityId: string;
  toIdentityId: string;
  controlX: number;
  controlY: number;
  directed: boolean;
  key: string;
};

export function projectIdentityGraph(
  central: NarrativeIdentityView,
  identities: NarrativeIdentityView[],
  relationships: NarrativeRelationshipSummary[],
  types: RelationshipTypeDefinition[],
) {
  const identityById = new Map(identities.map((identity) => [identity.identityId, identity]));
  identityById.set(central.identityId, central);
  const typeById = new Map(types.map((type) => [type.relationshipTypeId, type]));
  const connectedIds = new Set<string>();
  for (const relationship of relationships) {
    if (!relationship.participants.some((participant) => participant.identityId === central.identityId)) continue;
    for (const participant of relationship.participants) {
      if (participant.identityId !== central.identityId) connectedIds.add(participant.identityId);
    }
  }

  const neighborIds = [...connectedIds].sort((a, b) =>
    (identityById.get(a)?.primaryName ?? a).localeCompare(identityById.get(b)?.primaryName ?? b),
  );
  const nodes: WikiGraphNode[] = [{ identityId: central.identityId, identity: central, x: 500, y: 320, central: true }];
  const rx = neighborIds.length > 5 ? 370 : 335;
  const ry = neighborIds.length > 5 ? 245 : 220;
  neighborIds.forEach((identityId, index) => {
    const angle = -Math.PI / 2 + (2 * Math.PI * index) / Math.max(neighborIds.length, 1);
    nodes.push({
      identityId,
      identity: identityById.get(identityId) ?? null,
      x: 500 + Math.cos(angle) * rx,
      y: 320 + Math.sin(angle) * ry,
      central: false,
    });
  });
  const pointById = new Map(nodes.map((node) => [node.identityId, node]));
  const pending: Omit<WikiGraphEdge, "controlX" | "controlY">[] = [];
  const edgeKeys = new Set<string>();
  for (const relationship of relationships) {
    const participants = relationship.participants;
    if (!participants.some((participant) => participant.identityId === central.identityId)) continue;
    const others = participants.filter((participant) => participant.identityId !== central.identityId);
    const directedPairs = relationship.direction === "DIRECTED"
      ? participants[0]!.identityId === central.identityId
        ? others.map((other) => [central.identityId, other.identityId] as const)
        : [[participants[0]!.identityId, central.identityId] as const]
      : others.map((other) => [central.identityId, other.identityId] as const);
    for (const [source, target] of directedPairs) {
      const key = `${relationship.relationshipId}:${source}:${target}`;
      if (edgeKeys.has(key)) continue;
      edgeKeys.add(key);
      pending.push({
        relationship,
        type: typeById.get(relationship.relationshipTypeId),
        fromIdentityId: source,
        toIdentityId: target,
        directed: relationship.direction === "DIRECTED",
        key,
      });
    }
  }

  const parallel = new Map<string, typeof pending>();
  for (const edge of pending) {
    const pair = [edge.fromIdentityId, edge.toIdentityId].sort().join(":");
    const group = parallel.get(pair) ?? [];
    group.push(edge);
    parallel.set(pair, group);
  }
  const edges: WikiGraphEdge[] = [];
  for (const group of parallel.values()) {
    group.forEach((edge, index) => {
      const from = pointById.get(edge.fromIdentityId)!;
      const to = pointById.get(edge.toIdentityId)!;
      const dx = to.x - from.x;
      const dy = to.y - from.y;
      const length = Math.hypot(dx, dy) || 1;
      const offset = (index - (group.length - 1) / 2) * 42;
      edges.push({
        ...edge,
        controlX: (from.x + to.x) / 2 - (dy / length) * offset,
        controlY: (from.y + to.y) / 2 + (dx / length) * offset,
      });
    });
  }
  return { nodes, edges, relationships: relationships.filter((relationship) => relationship.participants.some((p) => p.identityId === central.identityId)) };
}

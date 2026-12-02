import type { EditorialNode, WritingCollection, WritingDocument } from "./api.js";

function ordered(items: EditorialNode[]): EditorialNode[] {
  return [...items].sort((a, b) => a.order - b.order || a.id.localeCompare(b.id));
}

/** Returns document UUIDs in the persisted R2 order, traversing nested groups. */
export function getWorkDocumentOrder(collection: WritingCollection, workId: string, documents: WritingDocument[]): string[] {
  const available = new Set(documents.map((document) => document.id));
  const result: string[] = [];
  const visit = (parentId: string | null) => {
    for (const node of ordered(collection.nodes.filter((item) => item.workId === workId && item.parentId === parentId))) {
      if (node.kind === "GROUP") visit(node.id);
      else if (node.documentId && available.has(node.documentId)) result.push(node.documentId);
    }
  };
  visit(null);
  return result;
}

export function getDocumentEditorialPath(collection: WritingCollection, documentId: string): string[] {
  const node = collection.nodes.find((item) => item.kind === "DOCUMENT" && item.documentId === documentId);
  if (!node) return [];
  const byId = new Map(collection.nodes.map((item) => [item.id, item]));
  const path = [node.title];
  let parent = node.parentId ? byId.get(node.parentId) : undefined;
  while (parent) {
    path.unshift(parent.title);
    parent = parent.parentId ? byId.get(parent.parentId) : undefined;
  }
  const work = collection.works.find((item) => item.id === node.workId);
  if (work) path.unshift(work.title);
  return path;
}

export function getDocumentAncestors(collection: WritingCollection, documentId: string): string[] {
  const node = collection.nodes.find((item) => item.kind === "DOCUMENT" && item.documentId === documentId);
  if (!node) return [];
  const byId = new Map(collection.nodes.map((item) => [item.id, item]));
  const ids = [node.workId];
  let parent = node.parentId ? byId.get(node.parentId) : undefined;
  while (parent) {
    ids.push(parent.id);
    parent = parent.parentId ? byId.get(parent.parentId) : undefined;
  }
  return ids;
}

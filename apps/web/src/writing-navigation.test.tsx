import { describe, expect, it } from "vitest";
import type { EditorialNode, WritingCollection, WritingDocument } from "./api.js";
import { getDocumentAncestors, getDocumentEditorialPath, getWorkDocumentOrder } from "./writing-navigation.js";

const docs = ["a", "b", "c", "d", "same-1", "same-2", "orphan"].map((id) => ({ id, name: id.startsWith("same") ? "Capítulo.docx" : `${id}.docx` })) as WritingDocument[];
const work = (id: string, order: number) => ({ id, title: id, order });
const node = (id: string, workId: string, parentId: string | null, kind: EditorialNode["kind"], order: number, documentId?: string): EditorialNode => ({ id, workId, parentId, kind, title: documentId?.startsWith("same") ? "Capítulo" : id, order, ...(documentId ? { documentId } : {}) });

function fixture(): WritingCollection {
  return { schemaVersion: 1, revision: 4, works: [work("work-a", 0), work("work-b", 1)], nodes: [
    node("a", "work-a", null, "DOCUMENT", 0, "a"),
    node("group-a", "work-a", null, "GROUP", 1),
    node("b", "work-a", "group-a", "DOCUMENT", 0, "b"),
    node("nested", "work-a", "group-a", "GROUP", 1),
    node("c", "work-a", "nested", "DOCUMENT", 0, "c"),
    node("d", "work-a", null, "DOCUMENT", 2, "d"),
    node("same-1", "work-b", null, "DOCUMENT", 0, "same-1"),
    node("same-2", "work-b", null, "DOCUMENT", 1, "same-2"),
    node("missing", "work-b", null, "DOCUMENT", 2, "deleted"),
  ] };
}

describe("editorial writing navigation", () => {
  it("uses persisted sibling order and traverses nested groups without treating groups as documents", () => {
    expect(getWorkDocumentOrder(fixture(), "work-a", docs)).toEqual(["a", "b", "c", "d"]);
    const reordered = fixture();
    reordered.nodes = reordered.nodes.map((item) => item.id === "d" ? { ...item, order: 0 } : item.id === "a" ? { ...item, order: 2 } : item);
    expect(getWorkDocumentOrder(reordered, "work-a", docs)).toEqual(["d", "b", "c", "a"]);
  });

  it("does not cross works, preserves distinct UUIDs for duplicate titles, and skips unavailable documents", () => {
    expect(getWorkDocumentOrder(fixture(), "work-b", docs)).toEqual(["same-1", "same-2"]);
    expect(getWorkDocumentOrder(fixture(), "work-a", docs)).not.toContain("same-1");
  });

  it("returns real contextual path and expandable ancestors; orphans have no fictitious path", () => {
    expect(getDocumentEditorialPath(fixture(), "c")).toEqual(["work-a", "group-a", "nested", "c"]);
    expect(getDocumentAncestors(fixture(), "c")).toEqual(["work-a", "nested", "group-a"]);
    expect(getDocumentEditorialPath(fixture(), "orphan")).toEqual([]);
    expect(getDocumentAncestors(fixture(), "deleted")).toEqual(["work-b"]);
  });

  it("builds a long manuscript sequence from metadata without opening document content", () => {
    const nodes: EditorialNode[] = [];
    const generatedDocs = Array.from({ length: 500 }, (_, index) => ({ id: `long-${index}`, name: `${index}.docx` })) as WritingDocument[];
    for (let index = 0; index < 12; index++) nodes.push(node(`long-group-${index}`, "long-work", index ? `long-group-${index - 1}` : null, "GROUP", 0));
    for (let index = 0; index < generatedDocs.length; index++) nodes.push(node(`long-doc-${index}`, "long-work", `long-group-${11 - (index % 12)}`, "DOCUMENT", index, generatedDocs[index]!.id));
    const longCollection: WritingCollection = { schemaVersion: 1, revision: 1, works: [work("long-work", 0)], nodes };
    const result = getWorkDocumentOrder(longCollection, "long-work", generatedDocs);
    expect(result).toHaveLength(500);
    expect(new Set(result).size).toBe(500);
  });
});

import { afterEach, describe, expect, it } from "vitest";
import { existsSync } from "node:fs";
import { mkdir, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { VertoriaApplicationApi, type ApiResponse } from "../apps/server/src/application-api.js";
import { WritingEditorialStore, type EditorialNode, type EditorialWork } from "../apps/server/src/writing-editorial-store.js";
import { createBlankWritingDocx } from "../apps/web/src/writing-docx-template.js";
import { makeDocx } from "./document-fixtures.js";
import { makeFixtureCopy, removeFixtureCopy } from "./helpers.js";

const token = "writing-editorial-test-token";
const roots: string[] = [];
const apis: VertoriaApplicationApi[] = [];
const request = (api: VertoriaApplicationApi, method: string, url: string, body?: unknown) => api.handle({ method, url, headers: { host: "localhost", "x-vertoria-token": token }, ...(body === undefined ? {} : { body }) });
const data = <T,>(response: ApiResponse) => (response.body as { data: T }).data;
const errorCode = (response: ApiResponse) => (response.body as { error: { code: string } }).error.code;

async function setup(mode: "READ_ONLY" | "READ_WRITE" = "READ_WRITE") {
  const root = await makeFixtureCopy(); roots.push(root);
  const api = new VertoriaApplicationApi({ token, recentProjectsStore: { record: async () => undefined, list: async () => [], remove: async () => false, last: async () => null } }); apis.push(api);
  const opened = await request(api, "POST", "/api/v1/projects/open", { projectRoot: root, mode });
  const sessionId = data<{ session_id: string }>(opened).session_id;
  return { root, api, sessionId, collectionUrl: `/api/v1/projects/${sessionId}/writing/collection`, documentsUrl: `/api/v1/projects/${sessionId}/writing/documents` };
}

afterEach(async () => { await Promise.all(apis.splice(0).map((api) => api.close())); await Promise.all(roots.splice(0).map(removeFixtureCopy)); });

describe("Writing editorial collection API", () => {
  it.skipIf(!existsSync("C:\\Vertoria Projects\\Fixture Escritura 2B5B"))("persists typed editorial hierarchy units and reads legacy nodes without a type", async () => {
    const fixtureRoot = "C:\\Vertoria Projects\\Fixture Escritura 2B5B";
    const root = path.join(fixtureRoot, `.qa-editorial-units-${crypto.randomUUID()}`);
    const collectionFile = path.join(root, ".studio", "writing", "collection.json");
    const work = { id: crypto.randomUUID(), title: "Obra sintética", order: 0 };
    const documentId = crypto.randomUUID();
    const group = { id: crypto.randomUUID(), workId: work.id, parentId: null, kind: "GROUP" as const, title: "Parte I", order: 0 };
    const document = { id: crypto.randomUUID(), workId: work.id, parentId: group.id, kind: "DOCUMENT" as const, title: "Escena de apertura", order: 0, documentId };
    const documentIds = new Set([documentId]);
    try {
      await mkdir(path.dirname(collectionFile), { recursive: true });
      await writeFile(collectionFile, `${JSON.stringify({ schemaVersion: 1, revision: 0, works: [work], nodes: [group, document] })}\n`, "utf8");
      const store = new WritingEditorialStore(root);
      const legacy = await store.read(documentIds);
      expect(legacy.nodes.map((node) => node.unitType)).toEqual([undefined, undefined]);
      const updated = await store.update(0, {
        works: [work],
        nodes: [{ ...group, unitType: "PART" }, { ...document, unitType: "SCENE" }],
        documentStatuses: {},
      }, documentIds);
      expect(updated.nodes.map((node) => node.unitType)).toEqual(["PART", "SCENE"]);
      expect((await store.read(documentIds)).nodes.map((node) => node.unitType)).toEqual(["PART", "SCENE"]);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it.skipIf(!existsSync("C:\\Vertoria Projects\\Fixture Escritura 2B5B"))("persists and reads document status while accepting a legacy collection without statuses", async () => {
    const fixtureRoot = "C:\\Vertoria Projects\\Fixture Escritura 2B5B";
    const root = path.join(fixtureRoot, `.qa-editorial-status-${crypto.randomUUID()}`);
    const collectionFile = path.join(root, ".studio", "writing", "collection.json");
    const documentId = crypto.randomUUID();
    const documentIds = new Set([documentId]);
    try {
      await mkdir(path.dirname(collectionFile), { recursive: true });
      await writeFile(collectionFile, `${JSON.stringify({ schemaVersion: 1, revision: 0, works: [], nodes: [] })}\n`, "utf8");
      const store = new WritingEditorialStore(root);
      expect(await store.read(documentIds)).toMatchObject({ schemaVersion: 1, revision: 0, works: [], nodes: [] });
      const saved = await store.update(0, { works: [], nodes: [], documentStatuses: { [documentId]: "IN_REVIEW" } }, documentIds);
      expect(saved.documentStatuses).toEqual({ [documentId]: "IN_REVIEW" });
      expect((await store.read(documentIds)).documentStatuses).toEqual({ [documentId]: "IN_REVIEW" });
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("persists flexible works, groups, document references, titles, moves, and explicit order without changing document UUIDs", async () => {
    const { api, collectionUrl, documentsUrl } = await setup();
    const docC = data<{ id: string; name: string }>(await request(api, "POST", documentsUrl, new Uint8Array(makeDocx(["DOC-C content"])))) ;
    const docD = data<{ id: string }>(await request(api, "POST", documentsUrl, new Uint8Array(makeDocx(["DOC-D content"]))));
    const docE = data<{ id: string }>(await request(api, "POST", documentsUrl, new Uint8Array(makeDocx(["DOC-E content"]))));
    const before = data<{ revision: number; works: unknown[]; nodes: unknown[] }>(await request(api, "GET", collectionUrl));
    expect(before).toEqual({ schemaVersion: 1, revision: 0, works: [], nodes: [] });

    const work: EditorialWork = { id: crypto.randomUUID(), title: "OBRA DE PRUEBA", order: 0, notes: "La novela comienza durante la tormenta." };
    const partA: EditorialNode = { id: crypto.randomUUID(), workId: work.id, parentId: null, kind: "GROUP", title: "PARTE A", order: 0, notes: "Presentar el conflicto inicial." };
    const partB: EditorialNode = { id: crypto.randomUUID(), workId: work.id, parentId: null, kind: "GROUP", title: "PARTE B", order: 1 };
    const nodes: EditorialNode[] = [
      partA, partB,
      { id: crypto.randomUUID(), workId: work.id, parentId: partA.id, kind: "DOCUMENT" as const, title: "DOC-C", order: 0, documentId: docC.id },
      { id: crypto.randomUUID(), workId: work.id, parentId: partA.id, kind: "DOCUMENT" as const, title: "DOC-D", order: 1, documentId: docD.id },
      { id: crypto.randomUUID(), workId: work.id, parentId: partB.id, kind: "DOCUMENT" as const, title: "DOC-E", order: 0, documentId: docE.id },
    ];
    const created = data<{ revision: number; works: EditorialWork[]; nodes: EditorialNode[] }>(await request(api, "PUT", collectionUrl, { expectedRevision: 0, collection: { works: [work], nodes } }));
    expect(created.revision).toBe(1);
    expect(created.works[0]?.notes).toBe("La novela comienza durante la tormenta.");
    expect(created.nodes.find((node) => node.id === partA.id)?.notes).toBe("Presentar el conflicto inicial.");

    const docCNode = created.nodes.find((node) => node.documentId === docC.id)!;
    const docDNode = created.nodes.find((node) => node.documentId === docD.id)!;
    const docENode = created.nodes.find((node) => node.documentId === docE.id)!;
    const renamedNodes = created.nodes.map((node) => node.id === docCNode.id ? { ...node, title: "El despertar" } : node);
    const movedNodes = renamedNodes.map((node) => node.id === docDNode.id ? { ...node, parentId: partB.id, order: 1 } : node).map((node) => node.id === docENode.id ? { ...node, order: 0 } : node);
    const updated = data<{ revision: number; nodes: EditorialNode[] }>(await request(api, "PUT", collectionUrl, { expectedRevision: 1, collection: { works: [work], nodes: movedNodes } }));
    expect(updated.revision).toBe(2);
    expect(updated.nodes.find((node) => node.documentId === docC.id)).toMatchObject({ id: docCNode.id, title: "El despertar", documentId: docC.id });
    expect(updated.nodes.find((node) => node.documentId === docD.id)).toMatchObject({ id: docDNode.id, parentId: partB.id, order: 1 });
    expect(updated.nodes.filter((node) => node.parentId === partB.id).sort((a, b) => a.order - b.order).map((node) => node.documentId)).toEqual([docE.id, docD.id]);
    const persisted = data<{ revision: number; works: EditorialWork[]; nodes: EditorialNode[] }>(await request(api, "GET", collectionUrl));
    expect(persisted.revision).toBe(2);
    expect(persisted.works[0]?.notes).toBe("La novela comienza durante la tormenta.");
    expect(persisted.nodes.find((node) => node.id === partA.id)?.notes).toBe("Presentar el conflicto inicial.");
    const reopened = data<{ id: string; name: string }[]>(await request(api, "GET", documentsUrl));
    expect(reopened).toHaveLength(3); expect(reopened.find((document) => document.id === docC.id)?.name).toBe(docC.name);
    expect((await request(api, "GET", `${documentsUrl}/${docC.id}`)).statusCode).toBe(200);
  });

  it("rejects cycles, foreign document references, stale revisions, and READ_ONLY updates", async () => {
    const { api, collectionUrl, documentsUrl } = await setup();
    const doc = data<{ id: string }>(await request(api, "POST", documentsUrl, new Uint8Array(makeDocx(["synthetic"])))) ;
    const work = { id: crypto.randomUUID(), title: "Obra", order: 0 };
    const parent: EditorialNode = { id: crypto.randomUUID(), workId: work.id, parentId: null, kind: "GROUP", title: "Grupo padre", order: 0 };
    const child: EditorialNode = { id: crypto.randomUUID(), workId: work.id, parentId: parent.id, kind: "GROUP", title: "Grupo hijo", order: 0 };
    const documentNode: EditorialNode = { id: crypto.randomUUID(), workId: work.id, parentId: child.id, kind: "DOCUMENT", title: "Doc", order: 0, documentId: doc.id };
    const initial = { works: [work], nodes: [parent, child, documentNode] };
    expect((await request(api, "PUT", collectionUrl, { expectedRevision: 0, collection: initial })).statusCode).toBe(200);
    const cycle = [parent, { ...child, parentId: child.id }, documentNode];
    expect(errorCode(await request(api, "PUT", collectionUrl, { expectedRevision: 1, collection: { works: [work], nodes: cycle } }))).toBe("INVALID_WRITING_COLLECTION");
    const foreignDoc = [{ ...documentNode, documentId: crypto.randomUUID() }];
    expect(errorCode(await request(api, "PUT", collectionUrl, { expectedRevision: 1, collection: { works: [work], nodes: [parent, child, ...foreignDoc] } }))).toBe("INVALID_WRITING_COLLECTION");
    expect(errorCode(await request(api, "PUT", collectionUrl, { expectedRevision: 0, collection: initial }))).toBe("WRITING_COLLECTION_CONFLICT");
    const reopened = await setup("READ_ONLY");
    const readonlyWork: EditorialWork = { id: crypto.randomUUID(), title: "Solo consulta", order: 0 };
    expect((await request(reopened.api, "PUT", reopened.collectionUrl, { expectedRevision: 0, collection: { works: [readonlyWork], nodes: [] } })).statusCode).toBe(403);
    expect(data<{ revision: number; works: unknown[] }>(await request(reopened.api, "GET", reopened.collectionUrl))).toMatchObject({ revision: 0, works: [] });
  });

  it("accepts the built-in blank OOXML package for a newly requested document", async () => {
    const { api, documentsUrl } = await setup();
    const bytes = new Uint8Array(createBlankWritingDocx());
    const created = await request(api, "POST", `${documentsUrl}?name=Manuscrito.docx`, bytes);
    expect(created.statusCode).toBe(201);
    expect(data<{ name: string; size: number }>(created)).toMatchObject({ name: "Manuscrito.docx", size: bytes.byteLength });
  });
});

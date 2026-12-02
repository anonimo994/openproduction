import { randomUUID } from "node:crypto";
import path from "node:path";
import { z } from "zod";
import { LocalProjectStorage } from "../../../packages/core/src/infrastructure/storage/local-project-storage.js";
import { toRelativeProjectPath } from "../../../packages/core/src/domain/model.js";

const collectionPath = ".studio/writing/collection.json";
const uuid = z.string().uuid();
const editorialNotes = z.string().max(5_000).optional();
const editorialDocumentStatus = z.enum(["PENDING", "IN_PROGRESS", "IN_REVIEW", "COMPLETED"]);
const editorialUnitType = z.enum(["FOLDER", "VOLUME", "PART", "CHAPTER", "SCENE", "FRAGMENT", "DOCUMENT"]);
const workSchema = z.object({ id: uuid, title: z.string().trim().min(1).max(160), order: z.number().int().nonnegative(), notes: editorialNotes, sourceWorkId: z.string().regex(/^WORKR_[a-f0-9]{32}$/).optional() }).strict();
const nodeSchema = z.object({
  id: uuid,
  workId: uuid,
  parentId: uuid.nullable(),
  kind: z.enum(["GROUP", "DOCUMENT"]),
  title: z.string().trim().min(1).max(160),
  order: z.number().int().nonnegative(),
  notes: editorialNotes,
  unitType: editorialUnitType.optional(),
  documentId: uuid.optional(),
  sourceDocumentId: z.string().min(1).max(200).optional(),
}).strict().superRefine((node, context) => {
  if (node.kind === "DOCUMENT" && !node.documentId) context.addIssue({ code: "custom", message: "Document nodes require documentId" });
  if (node.kind === "GROUP" && node.documentId) context.addIssue({ code: "custom", message: "Group nodes cannot reference a document" });
  if (node.unitType && node.kind === "GROUP" && !["FOLDER", "VOLUME", "PART", "CHAPTER", "SCENE"].includes(node.unitType)) context.addIssue({ code: "custom", message: "Group unit type is incompatible" });
  if (node.unitType && node.kind === "DOCUMENT" && !["DOCUMENT", "CHAPTER", "SCENE", "FRAGMENT"].includes(node.unitType)) context.addIssue({ code: "custom", message: "Document unit type is incompatible" });
});
const payloadSchema = z.object({ works: z.array(workSchema).max(500), nodes: z.array(nodeSchema).max(20_000), documentStatuses: z.record(uuid, editorialDocumentStatus).optional() }).strict();

export type EditorialWork = z.infer<typeof workSchema>;
export type EditorialNode = z.infer<typeof nodeSchema>;
export type EditorialDocumentStatus = z.infer<typeof editorialDocumentStatus>;
export type EditorialUnitType = z.infer<typeof editorialUnitType>;
export type WritingCollection = { schemaVersion: 1; revision: number; works: EditorialWork[]; nodes: EditorialNode[]; documentStatuses?: Record<string, EditorialDocumentStatus> };

export class WritingEditorialStoreError extends Error {
  constructor(readonly statusCode: number, readonly code: string, message: string) { super(message); }
}

const projectLocks = new Map<string, Promise<void>>();

/** Project-local editorial metadata only. Document bytes remain in WritingDocumentStore. */
export class WritingEditorialStore {
  private readonly storage: LocalProjectStorage;
  private readonly lockKey: string;

  constructor(projectRoot: string) {
    this.storage = new LocalProjectStorage(projectRoot);
    this.lockKey = path.resolve(projectRoot).toLocaleLowerCase();
  }

  async read(documentIds: ReadonlySet<string>, sourceDocumentIds: ReadonlySet<string> = new Set()): Promise<WritingCollection> {
    if (!(await this.storage.exists(toRelativeProjectPath(collectionPath)))) return emptyCollection();
    let parsed: unknown;
    try { parsed = JSON.parse(await this.storage.readText(toRelativeProjectPath(collectionPath))); }
    catch { throw new WritingEditorialStoreError(409, "WRITING_COLLECTION_INVALID", "Editorial collection metadata is unreadable"); }
    return validateCollection(parsed, documentIds, sourceDocumentIds);
  }

  async update(expectedRevision: number, payload: unknown, documentIds: ReadonlySet<string>, sourceDocumentIds: ReadonlySet<string> = new Set()): Promise<WritingCollection> {
    return this.withProjectLock(async () => {
      const current = await this.read(documentIds, sourceDocumentIds);
      if (!Number.isInteger(expectedRevision) || expectedRevision < 0 || expectedRevision !== current.revision) {
        throw new WritingEditorialStoreError(409, "WRITING_COLLECTION_CONFLICT", "The editorial collection changed; reload before saving");
      }
      const parsed = payloadSchema.safeParse(payload);
      if (!parsed.success) throw new WritingEditorialStoreError(400, "INVALID_WRITING_COLLECTION", "Editorial collection payload is invalid");
      const next = validateCollection({ schemaVersion: 1, revision: current.revision + 1, ...parsed.data }, documentIds, sourceDocumentIds);
      assertStableExistingRecords(current, next);
      await this.storage.writeTextAtomic(toRelativeProjectPath(collectionPath), `${JSON.stringify(next, null, 2)}\n`);
      return next;
    });
  }

  async linkSourceWork(sourceWork: { sourceWorkId: string; title: string; chapters: { sourceDocumentId: string; title: string }[] }, documentIds: ReadonlySet<string>, sourceDocumentIds: ReadonlySet<string>, targetEditorialWorkId?: string): Promise<{ collection: WritingCollection; targetEditorialWorkId: string; linkedChapterCount: number; alreadyLinkedChapterCount: number }> {
    return this.withProjectLock(async () => {
      const current = await this.read(documentIds, sourceDocumentIds);
      const linked = current.works.find((work) => work.sourceWorkId === sourceWork.sourceWorkId);
      if (linked && targetEditorialWorkId && linked.id !== targetEditorialWorkId) {
        throw new WritingEditorialStoreError(409, "SOURCE_WORK_ALREADY_LINKED", "Esta Work de origen ya está vinculada a otra obra editorial; no se movieron sus referencias.");
      }
      const targetId = targetEditorialWorkId ?? linked?.id;
      if (!targetId) {
        if (sourceWork.chapters.some((chapter) => current.nodes.some((node) => node.sourceDocumentId === chapter.sourceDocumentId))) {
          throw new WritingEditorialStoreError(409, "SOURCE_ALREADY_LINKED", "Un capítulo de esta obra ya está vinculado en otra obra editorial.");
        }
        const work: EditorialWork = { id: randomUUID(), title: sourceWork.title, order: nextOrder(current.works), sourceWorkId: sourceWork.sourceWorkId };
        const nodes: EditorialNode[] = sourceWork.chapters.map((chapter, order) => ({ id: randomUUID(), workId: work.id, parentId: null, kind: "GROUP", title: chapter.title, order, unitType: "CHAPTER", sourceDocumentId: chapter.sourceDocumentId }));
        const next = validateCollection({ schemaVersion: 1, revision: current.revision + 1, works: [...current.works, work], nodes: [...current.nodes, ...nodes], ...(current.documentStatuses ? { documentStatuses: current.documentStatuses } : {}) }, documentIds, sourceDocumentIds);
        await this.storage.writeTextAtomic(toRelativeProjectPath(collectionPath), `${JSON.stringify(next, null, 2)}\n`);
        return { collection: next, targetEditorialWorkId: work.id, linkedChapterCount: nodes.length, alreadyLinkedChapterCount: 0 };
      }

      const target = current.works.find((work) => work.id === targetId);
      if (!target) throw new WritingEditorialStoreError(404, "EDITORIAL_WORK_NOT_FOUND", "La obra editorial de destino no pertenece a la colección de este proyecto.");
      if (target.sourceWorkId && target.sourceWorkId !== sourceWork.sourceWorkId) {
        throw new WritingEditorialStoreError(409, "EDITORIAL_WORK_SOURCE_CONFLICT", "La obra editorial de destino ya está vinculada a otra Work de origen.");
      }
      if (linked && linked.id !== target.id) {
        throw new WritingEditorialStoreError(409, "SOURCE_WORK_ALREADY_LINKED", "Esta Work de origen ya está vinculada a otra obra editorial; no se movieron sus referencias.");
      }

      const chapterIds = new Set(sourceWork.chapters.map((chapter) => chapter.sourceDocumentId));
      const existingNodes = current.nodes.filter((node) => node.sourceDocumentId && chapterIds.has(node.sourceDocumentId));
      const elsewhere = existingNodes.find((node) => node.workId !== target.id);
      if (elsewhere) throw new WritingEditorialStoreError(409, "SOURCE_CHAPTER_ALREADY_LINKED", "Un capítulo de origen ya está vinculado a otra obra editorial; no se duplicó ni movió.");
      const existingIds = new Set(existingNodes.map((node) => node.sourceDocumentId));
      const missingChapters = sourceWork.chapters.filter((chapter) => !existingIds.has(chapter.sourceDocumentId));
      const needsWorkLink = target.sourceWorkId !== sourceWork.sourceWorkId;
      if (!needsWorkLink && missingChapters.length === 0) {
        return { collection: current, targetEditorialWorkId: target.id, linkedChapterCount: 0, alreadyLinkedChapterCount: existingNodes.length };
      }

      const nextWork = needsWorkLink ? { ...target, sourceWorkId: sourceWork.sourceWorkId } : target;
      const nextWorks = current.works.map((work) => work.id === target.id ? nextWork : work);
      let nextOrderValue = nextOrder(current.nodes.filter((node) => node.workId === target.id && node.parentId === null));
      const newNodes: EditorialNode[] = missingChapters.map((chapter) => ({ id: randomUUID(), workId: target.id, parentId: null, kind: "GROUP", title: chapter.title, order: nextOrderValue++, unitType: "CHAPTER", sourceDocumentId: chapter.sourceDocumentId }));
      const next = validateCollection({ schemaVersion: 1, revision: current.revision + 1, works: nextWorks, nodes: [...current.nodes, ...newNodes], ...(current.documentStatuses ? { documentStatuses: current.documentStatuses } : {}) }, documentIds, sourceDocumentIds);
      await this.storage.writeTextAtomic(toRelativeProjectPath(collectionPath), `${JSON.stringify(next, null, 2)}\n`);
      return { collection: next, targetEditorialWorkId: target.id, linkedChapterCount: newNodes.length, alreadyLinkedChapterCount: existingNodes.length };
    });
  }

  private async withProjectLock<T>(run: () => Promise<T>): Promise<T> {
    const previous = projectLocks.get(this.lockKey) ?? Promise.resolve();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const queued = previous.then(() => gate);
    projectLocks.set(this.lockKey, queued);
    await previous;
    try { return await run(); }
    finally {
      release();
      if (projectLocks.get(this.lockKey) === queued) projectLocks.delete(this.lockKey);
    }
  }
}

export function emptyCollection(): WritingCollection { return { schemaVersion: 1, revision: 0, works: [], nodes: [] }; }
export function newEditorialId(): string { return randomUUID(); }

function validateCollection(value: unknown, documentIds: ReadonlySet<string>, sourceDocumentIds: ReadonlySet<string> = new Set()): WritingCollection {
  const outer = z.object({ schemaVersion: z.literal(1), revision: z.number().int().nonnegative(), works: z.array(workSchema), nodes: z.array(nodeSchema), documentStatuses: z.record(uuid, editorialDocumentStatus).optional() }).strict().safeParse(value);
  if (!outer.success) throw new WritingEditorialStoreError(409, "WRITING_COLLECTION_INVALID", "Editorial collection metadata is invalid");
  const workIds = new Set<string>();
  const allEditorialIds = new Set<string>();
  const workOrders = new Set<number>();
  const sourceWorkIds = new Set<string>();
  for (const work of outer.data.works) {
    if (workIds.has(work.id) || allEditorialIds.has(work.id) || workOrders.has(work.order)) invalid("Work identity or order is duplicated");
    workIds.add(work.id); allEditorialIds.add(work.id); workOrders.add(work.order);
    if (work.sourceWorkId) { if (sourceWorkIds.has(work.sourceWorkId)) invalid("A source work may be linked only once"); sourceWorkIds.add(work.sourceWorkId); }
  }
  const nodes = new Map<string, EditorialNode>();
  const documentNodeIds = new Set<string>();
  const sourceNodeIds = new Set<string>();
  const siblingOrders = new Set<string>();
  for (const node of outer.data.nodes) {
    if (allEditorialIds.has(node.id)) invalid("Editorial node identity is duplicated");
    allEditorialIds.add(node.id); nodes.set(node.id, node);
    if (!workIds.has(node.workId)) invalid("Editorial node references an unknown work");
    const orderKey = `${node.workId}\0${node.parentId ?? "ROOT"}\0${node.order}`;
    if (siblingOrders.has(orderKey)) invalid("Sibling order is duplicated");
    siblingOrders.add(orderKey);
    if (node.kind === "DOCUMENT") {
      const documentId = node.documentId!;
      if (!documentIds.has(documentId)) invalid("Editorial node references a document outside this project");
      if (documentNodeIds.has(documentId)) invalid("A document may appear only once in the collection");
      documentNodeIds.add(documentId);
      if (allEditorialIds.has(documentId)) invalid("Editorial IDs and document IDs must remain distinct");
    }
    if (node.sourceDocumentId) {
      if (!sourceDocumentIds.has(node.sourceDocumentId) || node.kind !== "GROUP" || node.unitType !== "CHAPTER") invalid("Linked chapter must reference an existing source document as a chapter group");
      if (sourceNodeIds.has(node.sourceDocumentId)) invalid("A source document may appear only once in the editorial collection");
      if (!outer.data.works.some((work) => work.id === node.workId && work.sourceWorkId)) invalid("Linked chapter must belong to a linked source work");
      sourceNodeIds.add(node.sourceDocumentId);
    }
  }
  for (const documentId of Object.keys(outer.data.documentStatuses ?? {})) {
    if (!documentIds.has(documentId)) invalid("Document status references a document outside this project");
  }
  for (const node of nodes.values()) {
    if (node.parentId === null) continue;
    if (node.parentId === node.id) invalid("A group cannot contain itself");
    const parent = nodes.get(node.parentId);
    if (!parent || parent.kind !== "GROUP" || parent.workId !== node.workId) invalid("Parent must be a group in the same work");
    const visited = new Set<string>([node.id]);
    let cursor: EditorialNode | undefined = parent;
    while (cursor) {
      if (visited.has(cursor.id)) invalid("Editorial hierarchy contains a cycle");
      visited.add(cursor.id);
      cursor = cursor.parentId ? nodes.get(cursor.parentId) : undefined;
    }
  }
  const { documentStatuses, ...collection } = outer.data;
  return documentStatuses === undefined ? collection : { ...collection, documentStatuses };
}

function assertStableExistingRecords(previous: WritingCollection, next: WritingCollection): void {
  const nextWorks = new Map(next.works.map((work) => [work.id, work]));
  const nextNodes = new Map(next.nodes.map((node) => [node.id, node]));
  for (const work of previous.works) if (work.sourceWorkId && nextWorks.get(work.id)?.sourceWorkId !== work.sourceWorkId) invalid("Linked source work identity must be preserved");
  for (const work of next.works) if (work.sourceWorkId && !previous.works.some((prior) => prior.id === work.id && prior.sourceWorkId === work.sourceWorkId)) invalid("Source work links can only be created through explicit adoption");
  for (const node of next.nodes) if (node.sourceDocumentId && !previous.nodes.some((prior) => prior.id === node.id && prior.sourceDocumentId === node.sourceDocumentId)) invalid("Source chapter links can only be created through explicit adoption");
  for (const work of previous.works) if (!nextWorks.has(work.id)) invalid("Existing works cannot be removed in this version");
  for (const node of previous.nodes) {
    const replacement = nextNodes.get(node.id);
    if (!replacement) {
      if (node.sourceDocumentId) invalid("Linked source chapters cannot be removed from the editorial collection");
      if (node.kind !== "GROUP" || previous.nodes.some((child) => child.parentId === node.id)) invalid("Only an empty group can be removed in this version");
      continue;
    }
    if (replacement.kind !== node.kind || replacement.documentId !== node.documentId || replacement.sourceDocumentId !== node.sourceDocumentId) invalid("Existing editorial identities and document links must be preserved");
    if (node.sourceDocumentId && (replacement.workId !== node.workId || replacement.parentId !== node.parentId || replacement.order !== node.order || replacement.title !== node.title)) invalid("Linked source chapter identity, provenance, and order must be preserved");
  }
}

function invalid(message: string): never { throw new WritingEditorialStoreError(400, "INVALID_WRITING_COLLECTION", message); }
function nextOrder(items: { order: number }[]): number { return items.length ? Math.max(...items.map((item) => item.order)) + 1 : 0; }

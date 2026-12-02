import { randomUUID } from "node:crypto";
import { lstat, mkdir, open, readFile, realpath, rename, rm } from "node:fs/promises";
import path from "node:path";
import type { ProjectAccessMode } from "../application/production-service.js";
import { NarrativeTimelineEntrySchema, NarrativeTimelineSchema, type NarrativeTimeline, type NarrativeTimelineEntry } from "../domain/narrative-timeline.js";

const locks = new Map<string, Promise<void>>();
export class NarrativeTimelineError extends Error { constructor(readonly code: string, message: string) { super(message); this.name = "NarrativeTimelineError"; } }
export class NarrativeTimelineStore {
  private readonly root: string;
  constructor(projectRoot: string, private readonly projectId: string, private readonly mode: ProjectAccessMode, private readonly clock = () => new Date().toISOString(), private readonly idGenerator: () => string = () => randomUUID()) { this.root = path.resolve(projectRoot); }
  async list(): Promise<NarrativeTimelineEntry[]> { return (await this.read()).entries; }
  async create(input: Omit<NarrativeTimelineEntry, "eventId"|"projectId"|"revision"|"createdAt"|"updatedAt"|"history">): Promise<NarrativeTimelineEntry> {
    this.assertWritable(); const now = this.clock();
    return this.transact((timeline) => {
      const entry = NarrativeTimelineEntrySchema.parse({ ...input, eventId: this.idGenerator(), projectId: this.projectId, revision: 1, createdAt: now, updatedAt: now, history: [{ revision: 1, changedAt: now, summary: "Evento creado manualmente" }] });
      timeline.entries.push(entry); return entry;
    });
  }
  async update(eventId: string, expectedRevision: number, patch: Partial<Pick<NarrativeTimelineEntry, "title"|"description"|"eventIdentityId"|"participantIdentityIds"|"placeIdentityIds"|"chronologicalOrder"|"temporalKind"|"temporalLabel"|"periodLabel"|"appearances"|"provenance"|"editorialStatus">>): Promise<NarrativeTimelineEntry> {
    this.assertWritable(); const now = this.clock();
    return this.transact((timeline) => {
      const current = timeline.entries.find((entry) => entry.eventId === eventId);
      if (!current) throw new NarrativeTimelineError("EVENT_NOT_FOUND", "El acontecimiento no existe.");
      if (current.revision !== expectedRevision) throw new NarrativeTimelineError("REVISION_CONFLICT", "El acontecimiento cambió desde la última lectura.");
      const updated = NarrativeTimelineEntrySchema.parse({ ...current, ...patch, revision: current.revision + 1, updatedAt: now, history: [...current.history, { revision: current.revision + 1, changedAt: now, summary: "Evento actualizado" }] });
      timeline.entries[timeline.entries.indexOf(current)] = updated; return updated;
    });
  }
  private assertWritable() { if (this.mode !== "READ_WRITE") throw new NarrativeTimelineError("READ_ONLY", "El proyecto está abierto en modo de solo lectura."); }
  private async read(): Promise<NarrativeTimeline> {
    const target = path.join(this.root, ".studio", "narrative-timeline", "timeline.json");
    try {
      const rootReal = await realpath(this.root); const directory = path.dirname(target);
      const dirStat = await lstat(directory); const fileStat = await lstat(target);
      if (!dirStat.isDirectory() || dirStat.isSymbolicLink() || !fileStat.isFile() || fileStat.isSymbolicLink() || !inside(rootReal, await realpath(target))) throw new Error("unsafe timeline path");
      const parsed = NarrativeTimelineSchema.safeParse(JSON.parse(await readFile(target, "utf8")) as unknown);
      if (!parsed.success || parsed.data.projectId !== this.projectId) throw new Error("invalid timeline schema/project");
      return parsed.data;
    } catch (error) { if (isMissing(error)) return { schemaVersion: "1", projectId: this.projectId, entries: [] }; throw new NarrativeTimelineError("INVALID_TIMELINE", "La cronología no es válida o su ruta no es segura; se conservó sin cambios."); }
  }
  private async transact<T>(operation: (timeline: NarrativeTimeline) => T): Promise<T> {
    const canonical = await realpath(this.root); const key = process.platform === "win32" ? canonical.toLowerCase() : canonical;
    const previous = locks.get(key) ?? Promise.resolve(); let release!: () => void; const gate = new Promise<void>((resolve) => { release = resolve; }); const tail = previous.then(() => gate); locks.set(key, tail); await previous;
    try { const timeline = await this.read(); const result = operation(timeline); const parsed = NarrativeTimelineSchema.safeParse(timeline); if (!parsed.success) throw new NarrativeTimelineError("INVALID_TIMELINE", "La operación produciría una cronología inválida; no se escribió."); await this.write(parsed.data); return result; }
    finally { release(); if (locks.get(key) === tail) locks.delete(key); }
  }
  private async write(value: NarrativeTimeline) {
    const rootReal = await realpath(this.root); const studio = path.join(this.root, ".studio"); await ensureDirectory(this.root, studio, rootReal);
    const directory = path.join(studio, "narrative-timeline"); await ensureDirectory(this.root, directory, rootReal);
    const target = path.join(directory, "timeline.json"); const temp = `${target}.tmp-${randomUUID()}`; const handle = await open(temp, "wx");
    try { await handle.writeFile(`${JSON.stringify(value, null, 2)}\n`, "utf8"); await handle.sync(); } finally { await handle.close(); }
    try { const old = await lstat(target).catch((error) => isMissing(error) ? undefined : Promise.reject(error)); if (old && (old.isSymbolicLink() || !old.isFile())) throw new Error("unsafe timeline target"); await rename(temp, target); }
    catch (error) { await rm(temp, { force: true }).catch(() => undefined); throw error; }
  }
}
async function ensureDirectory(root: string, directory: string, rootReal: string) { await mkdir(directory).catch((error) => { if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error; }); const stat = await lstat(directory); if (!stat.isDirectory() || stat.isSymbolicLink() || !inside(rootReal, await realpath(directory))) throw new NarrativeTimelineError("UNSAFE_PATH", "La ruta de cronología no es segura."); }
function inside(root: string, target: string) { const relative = path.relative(root, target); return relative === "" || (!relative.startsWith(`..${path.sep}`) && relative !== ".." && !path.isAbsolute(relative)); }
function isMissing(error: unknown) { return typeof error === "object" && error !== null && "code" in error && (error as NodeJS.ErrnoException).code === "ENOENT"; }

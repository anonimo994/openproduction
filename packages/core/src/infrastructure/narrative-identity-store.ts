import { createHash, randomUUID } from "node:crypto";
import { lstat, mkdir, open, readFile, realpath, rename, rm } from "node:fs/promises";
import path from "node:path";
import type { ProjectAccessMode } from "../application/production-service.js";
import { NARRATIVE_IDENTITY_SCHEMA_VERSION, NarrativeIdentityRegistrySchema, type NarrativeIdentityRegistry } from "../domain/narrative-identities.js";

const registryPath = ".studio/narrative-identities/registry.json";
const locks = new Map<string, Promise<void>>();
export class NarrativeIdentityStoreError extends Error { constructor(readonly code: string, message: string) { super(message); this.name = "NarrativeIdentityStoreError"; } }

export class NarrativeIdentityStore {
  private readonly root: string;
  constructor(projectRoot: string, private readonly projectId: string, private readonly mode: ProjectAccessMode) { this.root = path.resolve(projectRoot); }

  async read(): Promise<NarrativeIdentityRegistry> {
    const target = path.join(this.root, ...registryPath.split("/"));
    try {
      const rootReal = await realpath(this.root); const directory = path.dirname(target);
      const dirStat = await lstat(directory); const fileStat = await lstat(target);
      if (!dirStat.isDirectory() || dirStat.isSymbolicLink() || !fileStat.isFile() || fileStat.isSymbolicLink() || !inside(rootReal, await realpath(target))) throw new Error("unsafe registry path");
      const parsed = NarrativeIdentityRegistrySchema.safeParse(JSON.parse(await readFile(target, "utf8")) as unknown);
      if (!parsed.success || parsed.data.projectId !== this.projectId) throw new Error("invalid registry schema/project");
      return parsed.data;
    } catch (error) {
      if (isMissing(error)) return emptyRegistry(this.projectId);
      if (error instanceof NarrativeIdentityStoreError) throw error;
      throw new NarrativeIdentityStoreError("INVALID_IDENTITY_REGISTRY", "El registro de identidades no es válido o su ruta no es segura; se conservó sin cambios.");
    }
  }

  async transact<T>(operation: (registry: NarrativeIdentityRegistry) => T | Promise<T>): Promise<T> {
    if (this.mode !== "READ_WRITE") throw new NarrativeIdentityStoreError("READ_ONLY", "El proyecto está en modo de solo lectura.");
    return this.exclusive(async () => {
      const registry = await this.read();
      const before = JSON.stringify(registry);
      const result = await operation(registry);
      if (JSON.stringify(registry) === before) return result;
      registry.revision += 1;
      const validated = NarrativeIdentityRegistrySchema.safeParse(registry);
      if (!validated.success) throw new NarrativeIdentityStoreError("INVALID_IDENTITY_REGISTRY", "La operación produciría un registro inválido; no se escribió.");
      await this.write(validated.data);
      return result;
    });
  }

  private async write(registry: NarrativeIdentityRegistry): Promise<void> {
    const rootReal = await realpath(this.root); const studio = path.join(this.root, ".studio");
    await ensureSafeDirectory(this.root, studio, rootReal);
    const dir = path.join(studio, "narrative-identities"); await ensureSafeDirectory(this.root, dir, rootReal);
    const target = path.join(dir, "registry.json");
    try { const prior = await lstat(target); if (!prior.isFile() || prior.isSymbolicLink()) throw new Error("unsafe target"); }
    catch (error) { if (!isMissing(error)) throw new NarrativeIdentityStoreError("INVALID_IDENTITY_PATH", "El destino del registro no es un archivo regular seguro."); }
    const temporary = `${target}.tmp-${randomUUID()}`;
    let handle: Awaited<ReturnType<typeof open>> | undefined;
    try {
      handle = await open(temporary, "wx");
      await handle.writeFile(`${JSON.stringify(registry, null, 2)}\n`, "utf8"); await handle.sync(); await handle.close(); handle = undefined;
      await rename(temporary, target);
    } catch (error) {
      if (handle) await handle.close().catch(() => undefined);
      await rm(temporary, { force: true }).catch(() => undefined);
      throw new NarrativeIdentityStoreError("IDENTITY_WRITE_FAILED", "No se pudo guardar el registro; la versión previa se conservó.");
    }
  }

  private async exclusive<T>(operation: () => Promise<T>): Promise<T> {
    const canonical = await realpath(this.root); const key = process.platform === "win32" ? canonical.toLocaleLowerCase("en-US") : canonical;
    const previous = locks.get(key) ?? Promise.resolve(); let release!: () => void;
    const current = new Promise<void>((resolve) => { release = resolve; }); const tail = previous.then(() => current); locks.set(key, tail);
    await previous; try { return await operation(); } finally { release(); if (locks.get(key) === tail) locks.delete(key); }
  }
}

export function emptyRegistry(projectId: string): NarrativeIdentityRegistry {
  return { schemaVersion: NARRATIVE_IDENTITY_SCHEMA_VERSION, projectId, revision: 0, identities: [], relationshipTypes: [], relationships: [], idempotency: [] };
}
export function payloadHash(value: unknown): string { return createHash("sha256").update(JSON.stringify(value)).digest("hex"); }
function inside(root: string, target: string): boolean { const relative = path.relative(root, target); return relative === "" || (!relative.startsWith(`..${path.sep}`) && relative !== ".." && !path.isAbsolute(relative)); }
function isMissing(error: unknown): boolean { return typeof error === "object" && error !== null && "code" in error && (error as NodeJS.ErrnoException).code === "ENOENT"; }
async function ensureSafeDirectory(root: string, directory: string, rootReal: string): Promise<void> {
  try { await mkdir(directory); } catch (error) { if (!isExists(error)) throw error; }
  const info = await lstat(directory); if (!info.isDirectory() || info.isSymbolicLink() || !inside(rootReal, await realpath(directory))) throw new NarrativeIdentityStoreError("INVALID_IDENTITY_PATH", "La carpeta del registro no es segura.");
  const relative = path.relative(root, directory); if (relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) throw new NarrativeIdentityStoreError("INVALID_IDENTITY_PATH", "La ruta del registro sale del proyecto.");
}
function isExists(error: unknown): boolean { return typeof error === "object" && error !== null && "code" in error && (error as NodeJS.ErrnoException).code === "EEXIST"; }

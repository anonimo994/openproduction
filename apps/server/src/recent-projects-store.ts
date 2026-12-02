import { createHash, randomUUID } from "node:crypto";
import { homedir } from "node:os";
import { open, readFile, realpath, rename, stat, mkdir, unlink } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";

const recordSchema = z.object({
  projectId: z.string().min(1),
  displayName: z.string().min(1),
  projectRoot: z.string().min(1),
  lastOpenedAt: z.string().datetime({ offset: true }),
  // Read old records without carrying the former mode into the current model.
  lastAccessMode: z.enum(["READ_ONLY", "READ_WRITE"]).optional(),
});
const fileSchema = z.object({ version: z.literal(1), projects: z.array(recordSchema).max(10) }).strict();

export type RecentProjectRecord = { projectId: string; displayName: string; projectRoot: string; lastOpenedAt: string };
export type RecentProjectView = RecentProjectRecord & { availability: "AVAILABLE" | "MISSING" };

export interface RecentProjectsStore {
  record(project: Omit<RecentProjectRecord, "projectRoot"> & { projectRoot: string }): Promise<void>;
  list(): Promise<RecentProjectView[]>;
  remove(projectId: string): Promise<boolean>;
  last(): Promise<RecentProjectView | null>;
}

/** Small app-local JSON preference store. It never reads or writes inside project roots except an existence check. */
export class FileRecentProjectsStore implements RecentProjectsStore {
  private readonly filePath: string;
  private pending: Promise<void> = Promise.resolve();

  constructor(private readonly appDataDirectory: string, private readonly limit = 10) {
    this.filePath = path.join(path.resolve(appDataDirectory), "recent-projects.json");
  }

  async record(input: Omit<RecentProjectRecord, "projectRoot"> & { projectRoot: string }): Promise<void> {
    await this.withLock(async () => {
      let canonicalRoot: string;
      try { canonicalRoot = await realpath(input.projectRoot); }
      catch { canonicalRoot = path.resolve(input.projectRoot); }
      const existing = await this.readRecords();
      const record = recordSchema.parse({ ...input, projectRoot: canonicalRoot });
      const canonicalKey = canonicalPath(canonicalRoot);
      const next = [record, ...existing.filter((item) =>
        item.projectId !== record.projectId && canonicalPath(item.projectRoot) !== canonicalKey,
      )].sort((left, right) => Date.parse(right.lastOpenedAt) - Date.parse(left.lastOpenedAt)).slice(0, this.limit);
      await this.writeRecords(next);
    });
  }

  async list(): Promise<RecentProjectView[]> {
    const records = await this.readRecords();
    return Promise.all(records.map(async (record) => ({
      ...record,
      availability: await projectExists(record.projectRoot) ? "AVAILABLE" as const : "MISSING" as const,
    })));
  }

  async last(): Promise<RecentProjectView | null> {
    return (await this.list())[0] ?? null;
  }

  async remove(projectId: string): Promise<boolean> {
    return this.withLock(async () => {
      const records = await this.readRecords();
      const next = records.filter((record) => record.projectId !== projectId);
      if (next.length === records.length) return false;
      await this.writeRecords(next);
      return true;
    });
  }

  private async readRecords(): Promise<RecentProjectRecord[]> {
    let text: string;
    try { text = await readFile(this.filePath, "utf8"); }
    catch (error) { if (isNodeError(error) && error.code === "ENOENT") return []; throw error; }
    const parsed = fileSchema.safeParse(JSON.parse(text) as unknown);
    if (!parsed.success) throw new Error("Local Recent Projects data is invalid.");
    return parsed.data.projects.map(({ lastAccessMode: _legacyMode, ...record }) => record);
  }

  private async writeRecords(projects: RecentProjectRecord[]): Promise<void> {
    await mkdir(path.dirname(this.filePath), { recursive: true });
    const tempPath = `${this.filePath}.tmp-${randomUUID()}`;
    const handle = await open(tempPath, "wx");
    try {
      await handle.writeFile(`${JSON.stringify({ version: 1, projects }, null, 2)}\n`, "utf8");
      await handle.sync();
      await handle.close();
      await rename(tempPath, this.filePath);
    } catch (error) {
      await handle.close().catch(() => undefined);
      await unlink(tempPath).catch(() => undefined);
      throw error;
    }
  }

  private async withLock<T>(work: () => Promise<T>): Promise<T> {
    const previous = this.pending;
    let release!: () => void;
    this.pending = new Promise<void>((resolve) => { release = resolve; });
    await previous;
    try { return await work(); }
    finally { release(); }
  }
}

export function defaultAppDataDirectory(env: NodeJS.ProcessEnv = process.env): string {
  const base = env.LOCALAPPDATA?.trim() || env.XDG_CONFIG_HOME?.trim() || path.join(homedir(), ".config");
  return path.join(base, "Vertoria");
}

export function recentProjectId(projectId: string | null, projectRoot: string): string {
  if (projectId) return projectId;
  const hash = createHash("sha256").update(canonicalPath(path.resolve(projectRoot)), "utf8").digest("hex");
  return `legacy-${hash}`;
}

function canonicalPath(value: string): string {
  const resolved = path.resolve(value);
  return process.platform === "win32" ? resolved.toLocaleLowerCase("en-US") : resolved;
}

async function projectExists(root: string): Promise<boolean> {
  try {
    if (!(await stat(root)).isDirectory()) return false;
    return (await stat(path.join(root, "project.sds.json"))).isFile();
  } catch { return false; }
}

function isNodeError(error: unknown): error is NodeJS.ErrnoException {
  return error instanceof Error && "code" in error;
}

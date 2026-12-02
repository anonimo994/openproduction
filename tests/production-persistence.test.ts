import { createHash } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { readFile, readdir, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { toRelativeProjectPath } from "../packages/core/src/domain/model.js";
import { openLocalProject } from "../packages/core/src/infrastructure/open-local-project.js";
import { LocalProjectStorage } from "../packages/core/src/infrastructure/storage/local-project-storage.js";
import { makeFixtureCopy, removeFixtureCopy } from "./helpers.js";

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map(removeFixtureCopy));
});

async function writableProject() {
  const root = await makeFixtureCopy();
  roots.push(root);
  const session = await openLocalProject(root, {
    mode: "READ_WRITE",
    idGenerator: uuidSequence(),
    clock: tickClock(),
  });
  return { root, session };
}

function uuidSequence(): () => string {
  let index = 1;
  return () => `00000000-0000-4000-8000-${String(index++).padStart(12, "0")}`;
}

function tickClock(): () => string {
  let tick = 0;
  return () => new Date(Date.UTC(2026, 0, 1, 0, 0, 0, tick++)).toISOString();
}

function dbCounts(root: string): Record<string, number> {
  const db = new DatabaseSync(path.join(root, ".studio", "studio.db"), { readOnly: true });
  try {
    const names = ["projects", "canon_chapters", "assets", "asset_aliases", "voice_assets", "episodes", "scenes", "shots"];
    return Object.fromEntries(names.map((name) => [name, Number((db.prepare(`SELECT COUNT(*) AS count FROM ${name}`).get() as { count: number }).count)]));
  } finally { db.close(); }
}

function dbRow(root: string, table: string, id: string): Record<string, unknown> {
  const db = new DatabaseSync(path.join(root, ".studio", "studio.db"), { readOnly: true });
  try { return db.prepare(`SELECT * FROM ${table} WHERE id = ?`).get(id) as Record<string, unknown>; }
  finally { db.close(); }
}

describe("M1B production persistence", () => {
  it("creates Episode/Scene/Shot, closes and reopens with IDs, hierarchy, order and versions intact", async () => {
    const { root, session } = await writableProject();
    const episode = await session.production.createEpisode({ code: "EP01", title: "First" });
    const scene = await session.production.createScene({ episodeId: episode.id, code: "SC01", title: "Arrival", order: 4 });
    const shot = await session.production.createShot({ sceneId: scene.id, code: "SH01", description: "Wide entrance", order: 2, durationMs: 4200 });
    await session.close();

    const reopened = await openLocalProject(root, { mode: "READ_WRITE", clock: tickClock() });
    try {
      await expect(reopened.production.getEpisode(episode.id)).resolves.toEqual(episode);
      await expect(reopened.production.getScene(scene.id)).resolves.toEqual(scene);
      await expect(reopened.production.getShot(shot.id)).resolves.toEqual(shot);
      expect(await reopened.production.listEpisodes()).toEqual([episode]);
      expect(await reopened.production.listScenes(episode.id)).toEqual([scene]);
      expect(await reopened.production.listShots(scene.id)).toEqual([shot]);
      expect(dbCounts(root)).toEqual({ projects: 1, canon_chapters: 2, assets: 2, asset_aliases: 1, voice_assets: 1, episodes: 1, scenes: 1, shots: 1 });
    } finally { await reopened.close(); }
  });

  it("increments versions, preserves createdAt, changes updatedAt and rejects stale writes", async () => {
    const { root, session } = await writableProject();
    const first = await session.production.createEpisode({ code: "EP01", title: "Draft" });
    const updated = await session.production.updateEpisode(first.id, 1, { title: "Approved title", status: "ACTIVE" });
    expect(updated.version).toBe(2);
    expect(updated.createdAt).toBe(first.createdAt);
    expect(updated.updatedAt).not.toBe(first.updatedAt);
    const jsonPath = path.join(root, "episodes", "EP01", "episode.json");
    const beforeStale = await readFile(jsonPath, "utf8");
    await expect(session.production.updateEpisode(first.id, 1, { title: "Stale" })).rejects.toMatchObject({ code: "VERSION_CONFLICT" });
    expect(await readFile(jsonPath, "utf8")).toBe(beforeStale);
    await session.close();
    const reopened = await openLocalProject(root, { mode: "READ_WRITE" });
    try { await expect(reopened.production.getEpisode("EP01")).resolves.toEqual(updated); }
    finally { await reopened.close(); }
  });

  it("updates Scene and Shot documents with expected versions and preserves their parents", async () => {
    const { root, session } = await writableProject();
    const episode = await session.production.createEpisode({ code: "EP01" });
    const scene = await session.production.createScene({ episodeId: episode.id, code: "SC01", order: 7 });
    const shot = await session.production.createShot({ sceneId: scene.id, code: "SH01", description: "First", order: 5, durationMs: 1000 });
    const nextScene = await session.production.updateScene(scene.id, 1, { order: 1, title: "Reordered" });
    const nextShot = await session.production.updateShot(shot.id, 1, { order: 0, durationMs: 1800, description: "Revised" });
    expect(nextScene).toMatchObject({ id: scene.id, episodeId: episode.id, version: 2, order: 1, createdAt: scene.createdAt });
    expect(nextShot).toMatchObject({ id: shot.id, sceneId: scene.id, version: 2, order: 0, durationMs: 1800, createdAt: shot.createdAt });
    await session.close();

    const reopened = await openLocalProject(root, { mode: "READ_WRITE" });
    try {
      await expect(reopened.production.getScene(scene.id)).resolves.toEqual(nextScene);
      await expect(reopened.production.getShot(shot.id)).resolves.toEqual(nextShot);
    } finally { await reopened.close(); }
  });

  it("writes authoritative JSON atomically and leaves no temporary siblings", async () => {
    const root = await makeFixtureCopy();
    roots.push(root);
    const storage = new LocalProjectStorage(root);
    const file = toRelativeProjectPath("03_EPISODES/ATOMIC/episode.json");
    await storage.writeTextAtomic(file, '{"complete":true}\n');
    await storage.writeTextAtomic(file, '{"complete":false}\n');
    expect(JSON.parse(await storage.readText(file))).toEqual({ complete: false });
    const siblings = await readdir(path.dirname(path.join(root, file)));
    expect(siblings).toEqual(["episode.json"]);
  });

  it("blocks unsafe storage targets on writable operations too", async () => {
    const root = await makeFixtureCopy();
    roots.push(root);
    const storage = new LocalProjectStorage(root);
    for (const candidate of ["../escape.json", "..\\escape.json", "C:\\Windows\\win.ini", "\\\\server\\share\\file"]) {
      await expect(storage.writeTextAtomic(toRelativeProjectPath(candidate), "unsafe")).rejects.toMatchObject({ code: "PATH_ESCAPE" });
    }
  });

  it("rejects writes in READ_ONLY mode before creating DB or entity files", async () => {
    const root = await makeFixtureCopy();
    roots.push(root);
    const session = await openLocalProject(root, { mode: "READ_ONLY" });
    try {
      await expect(session.production.createEpisode({ code: "EP01" })).rejects.toMatchObject({ code: "PROJECT_NOT_WRITABLE" });
      expect(session.snapshot.metadata.episodesRootPath).toBe("episodes");
      expect(await session.production.listEpisodes()).toEqual([]);
      expect(await new LocalProjectStorage(root).exists(toRelativeProjectPath(".studio/studio.db"))).toBe(false);
    } finally { await session.close(); }
  });

  it("rejects unsafe codes, duplicate scoped codes, missing parents and allows same scene code in another episode", async () => {
    const { session } = await writableProject();
    const p = session.production;
    for (const code of ["../EP", "..\\EP", "C:\\EP", "BAD/EP", "lower", "CON"]) {
      await expect(p.createEpisode({ code })).rejects.toMatchObject({ code: "INVALID_ENTITY_CODE" });
    }
    await expect(p.createScene({ episodeId: "missing", code: "SC01", order: 0 })).rejects.toMatchObject({ code: "PARENT_NOT_FOUND" });
    const ep1 = await p.createEpisode({ code: "EP01" });
    await expect(p.createEpisode({ code: "EP01" })).rejects.toMatchObject({ code: "ENTITY_ALREADY_EXISTS" });
    const sc1 = await p.createScene({ episodeId: ep1.id, code: "SC01", order: 2 });
    await expect(p.createScene({ episodeId: ep1.id, code: "SC01", order: 1 })).rejects.toMatchObject({ code: "ENTITY_ALREADY_EXISTS" });
    await expect(p.createShot({ sceneId: "missing", code: "SH01", description: "x", order: 0 })).rejects.toMatchObject({ code: "PARENT_NOT_FOUND" });
    await p.createShot({ sceneId: sc1.id, code: "SH01", description: "x", order: 0 });
    await expect(p.createShot({ sceneId: sc1.id, code: "SH01", description: "duplicate", order: 1 })).rejects.toMatchObject({ code: "ENTITY_ALREADY_EXISTS" });
    const ep2 = await p.createEpisode({ code: "EP02" });
    const sc2 = await p.createScene({ episodeId: ep2.id, code: "SC01", order: 0 });
    expect(sc2.code).toBe(sc1.code);
    await session.close();
  });

  it("rebuilds a deleted SQLite projection from authoritative files and SDS registries", async () => {
    const { root, session } = await writableProject();
    const episode = await session.production.createEpisode({ code: "EP01" });
    const scene = await session.production.createScene({ episodeId: episode.id, code: "SC01", order: 0 });
    const shot = await session.production.createShot({ sceneId: scene.id, code: "SH01", description: "Take", order: 0 });
    const docsBefore = await authoritativeHashes(root);
    await session.close();
    await rm(path.join(root, ".studio", "studio.db"));

    const reopened = await openLocalProject(root, { mode: "READ_WRITE" });
    try {
      expect(dbCounts(root)).toMatchObject({ canon_chapters: 2, assets: 2, asset_aliases: 1, voice_assets: 1, episodes: 1, scenes: 1, shots: 1 });
      await expect(reopened.production.getEpisode(episode.id)).resolves.toEqual(episode);
      await expect(reopened.production.getScene(scene.id)).resolves.toEqual(scene);
      await expect(reopened.production.getShot(shot.id)).resolves.toEqual(shot);
      expect(await authoritativeHashes(root)).toEqual(docsBefore);
    } finally { await reopened.close(); }
  });

  it("replaces corrupt SQLite without using it as a source of truth", async () => {
    const { root, session } = await writableProject();
    const episode = await session.production.createEpisode({ code: "EP01" });
    await session.close();
    await writeFile(path.join(root, ".studio", "studio.db"), Buffer.from("not a sqlite database"));

    const reopened = await openLocalProject(root, { mode: "READ_WRITE" });
    try {
      await expect(reopened.production.getEpisode(episode.id)).resolves.toEqual(episode);
      expect(dbCounts(root).episodes).toBe(1);
    } finally { await reopened.close(); }
  });

  it("rebuilds stale rows from the newer authoritative document", async () => {
    const { root, session } = await writableProject();
    const episode = await session.production.createEpisode({ code: "EP01", title: "v1" });
    const updated = await session.production.updateEpisode(episode.id, 1, { title: "v2" });
    await session.close();

    const db = new DatabaseSync(path.join(root, ".studio", "studio.db"));
    try { db.prepare("UPDATE episodes SET version = 1, title = 'stale'").run(); }
    finally { db.close(); }
    const reopened = await openLocalProject(root, { mode: "READ_WRITE" });
    try {
      expect(dbRow(root, "episodes", updated.id)).toMatchObject({ version: 2, title: "v2" });
      await expect(reopened.production.getEpisode(updated.id)).resolves.toEqual(updated);
    } finally { await reopened.close(); }
  });

  it("reports malformed authoritative JSON instead of hiding it with a valid SQLite row", async () => {
    const { root, session } = await writableProject();
    await session.production.createEpisode({ code: "EP01" });
    await session.close();
    await writeFile(path.join(root, "episodes", "EP01", "episode.json"), "{broken", "utf8");

    await expect(openLocalProject(root, { mode: "READ_WRITE" })).rejects.toMatchObject({ code: "INVALID_AUTHORITATIVE_DOCUMENT" });
    expect(dbCounts(root).episodes).toBe(1);
  });

  it("ignores legacy episode media and only indexes Vertoria documents in the defined locations", async () => {
    const { root, session } = await writableProject();
    await session.close();
    expect(dbCounts(root).episodes).toBe(0);
    const outside = path.join(root, "03_EPISODES", "random.json");
    await new LocalProjectStorage(root).mkdir(toRelativeProjectPath("03_EPISODES"));
    await writeFile(outside, JSON.stringify({ entity_type: "episode", id: "fake" }), "utf8");
    const reopened = await openLocalProject(root, { mode: "READ_WRITE" });
    try { expect(dbCounts(root).episodes).toBe(0); }
    finally { await reopened.close(); }
  });
});

async function authoritativeHashes(root: string): Promise<Record<string, string>> {
  const files = [
    "project.sds.json", "canon/manifest.json", "assets/registry.json", ".studio/aliases.json",
    "05_AUDIO/VOICES/voice-registry.json", "episodes/EP01/episode.json",
    "episodes/EP01/scenes/SC01/scene.json", "episodes/EP01/scenes/SC01/shots/SH01/shot.json",
  ];
  const hashes: Record<string, string> = {};
  for (const file of files) {
    try {
      const bytes = await readFile(path.join(root, file));
      hashes[file] = createHash("sha256").update(bytes).digest("hex");
    } catch (error) {
      if (!(error instanceof Error && "code" in error && error.code === "ENOENT")) throw error;
    }
  }
  return hashes;
}

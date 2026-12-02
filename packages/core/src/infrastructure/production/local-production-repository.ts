import { createHash, randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { rm } from "node:fs/promises";
import path from "node:path";
import { StudioError } from "../../application/errors.js";
import type {
  EpisodeChanges,
  ProductionStore,
  SceneChanges,
  ShotChanges,
} from "../../application/ports/production-store.js";
import type { WritableProjectStorage } from "../../application/ports/project-storage.js";
import { nextVersion, isSafeEntityCode, type Episode, type Scene, type Shot } from "../../domain/production-entities.js";
import { toRelativeProjectPath, type ProjectSnapshot, type RelativeProjectPath } from "../../domain/model.js";
import { episodeDocumentSchema, sceneDocumentSchema, shotDocumentSchema } from "./entity-schemas.js";
import type { ProjectReader } from "../../application/ports/project-reader.js";

const PROJECTION_SCHEMA_VERSION = "1.0";
const DB_RELATIVE_PATH = toRelativeProjectPath(".studio/studio.db");
const dbPathLock = new Map<string, Promise<void>>();

type SourceDocumentRow = {
  entity: Episode | Scene | Shot;
  sourcePath: RelativeProjectPath;
  sourceHash: string;
  sourceVersion: string;
};

export class LocalProductionRepository implements ProductionStore {
  private readonly rootPath: string;
  private readonly reader: ProjectReader;

  constructor(
    projectRoot: string,
    private readonly storage: WritableProjectStorage,
    private readonly initialSnapshot: ProjectSnapshot,
    private readonly clock: () => string = () => new Date().toISOString(),
    reader: ProjectReader,
  ) {
    this.rootPath = path.resolve(projectRoot);
    this.reader = reader;
  }

  async createEpisode(episode: Episode): Promise<Episode> {
    return this.withProjectLock(async () => {
      ensureCode(episode.code);
      const existing = await this.listEpisodes();
      if (existing.some((item) => item.code === episode.code || item.id === episode.id)) {
        throw new StudioError("ENTITY_ALREADY_EXISTS", `Episode already exists: ${episode.code}`);
      }
      const relativePath = this.episodeDocumentPath(episode.code);
      if (await this.storage.exists(relativePath)) throw new StudioError("ENTITY_ALREADY_EXISTS", `Episode path already exists: ${episode.code}`);
      await this.writeAuthoritative(relativePath, episodeToDocument(episode));
      await this.rebuildIndexAfterWrite();
      return episode;
    });
  }

  async updateEpisode(idOrCode: string, expectedVersion: number, changes: EpisodeChanges, updatedAt: string): Promise<Episode> {
    return this.withProjectLock(async () => {
      const current = await this.getEpisode(idOrCode);
      checkVersion(current.version, expectedVersion, current.id);
      const updated = updateTimestamp(nextVersion(current, changes, updatedAt), current.updatedAt);
      await this.writeAuthoritative(this.episodeDocumentPath(current.code), episodeToDocument(updated));
      await this.rebuildIndexAfterWrite();
      return updated;
    });
  }

  async getEpisode(idOrCode: string): Promise<Episode> {
    const matches = (await this.listEpisodes()).filter((item) => item.id === idOrCode || item.code === idOrCode);
    return uniqueMatch(matches, "episode", idOrCode);
  }

  async listEpisodes(): Promise<Episode[]> {
    const directories = await this.childDirectories(this.initialSnapshot.metadata.episodesRootPath);
    const episodes: Episode[] = [];
    for (const directory of directories) {
      const code = path.posix.basename(directory);
      if (!isSafeEntityCode(code)) continue;
      const documentPath = this.episodeDocumentPath(code);
      if (!(await this.storage.exists(documentPath))) continue;
      const episode = await this.readEpisode(documentPath);
      if (episode.code !== code) throw invalidDocument(documentPath, "Episode code does not match its folder");
      episodes.push(episode);
    }
    return episodes.sort((left, right) => compareText(left.code, right.code));
  }

  async createScene(scene: Scene): Promise<Scene> {
    return this.withProjectLock(async () => {
      ensureCode(scene.code);
      const parent = await this.findEpisodeById(scene.episodeId);
      if (!parent) throw new StudioError("PARENT_NOT_FOUND", `Episode not found: ${scene.episodeId}`);
      const existing = await this.listScenes(parent.id);
      if (existing.some((item) => item.code === scene.code || item.id === scene.id)) {
        throw new StudioError("ENTITY_ALREADY_EXISTS", `Scene already exists in ${parent.code}: ${scene.code}`);
      }
      const relativePath = this.sceneDocumentPath(parent.code, scene.code);
      if (await this.storage.exists(relativePath)) throw new StudioError("ENTITY_ALREADY_EXISTS", `Scene path already exists: ${scene.code}`);
      await this.writeAuthoritative(relativePath, sceneToDocument(scene));
      await this.rebuildIndexAfterWrite();
      return scene;
    });
  }

  async updateScene(idOrCode: string, expectedVersion: number, changes: SceneChanges, updatedAt: string): Promise<Scene> {
    return this.withProjectLock(async () => {
      const current = await this.getScene(idOrCode);
      checkVersion(current.version, expectedVersion, current.id);
      const updated = updateTimestamp(nextVersion(current, changes, updatedAt), current.updatedAt);
      const parent = await this.findEpisodeById(current.episodeId);
      if (!parent) throw new StudioError("PARENT_NOT_FOUND", `Episode not found: ${current.episodeId}`);
      await this.writeAuthoritative(this.sceneDocumentPath(parent.code, current.code), sceneToDocument(updated));
      await this.rebuildIndexAfterWrite();
      return updated;
    });
  }

  async getScene(idOrCode: string, episodeIdOrCode?: string): Promise<Scene> {
    const episodes = episodeIdOrCode ? [await this.getEpisode(episodeIdOrCode)] : await this.listEpisodes();
    const matches: Scene[] = [];
    for (const episode of episodes) {
      for (const scene of await this.listScenes(episode.id)) {
        if (scene.id === idOrCode || scene.code === idOrCode) matches.push(scene);
      }
    }
    return uniqueMatch(matches, "scene", idOrCode);
  }

  async listScenes(episodeIdOrCode: string): Promise<Scene[]> {
    const parent = await this.getEpisode(episodeIdOrCode);
    const sceneRoot = joinRelative(this.initialSnapshot.metadata.episodesRootPath, parent.code, "scenes");
    const directories = await this.childDirectories(sceneRoot);
    const scenes: Scene[] = [];
    for (const directory of directories) {
      const code = path.posix.basename(directory);
      if (!isSafeEntityCode(code)) continue;
      const documentPath = this.sceneDocumentPath(parent.code, code);
      if (!(await this.storage.exists(documentPath))) continue;
      const scene = await this.readScene(documentPath);
      if (scene.code !== code || scene.episodeId !== parent.id) throw invalidDocument(documentPath, "Scene identity/parent does not match its location");
      scenes.push(scene);
    }
    return scenes.sort((left, right) => left.order - right.order || compareText(left.code, right.code));
  }

  async createShot(shot: Shot): Promise<Shot> {
    return this.withProjectLock(async () => {
      ensureCode(shot.code);
      const parent = await this.findSceneById(shot.sceneId);
      if (!parent) throw new StudioError("PARENT_NOT_FOUND", `Scene not found: ${shot.sceneId}`);
      const existing = await this.listShots(parent.id);
      if (existing.some((item) => item.code === shot.code || item.id === shot.id)) {
        throw new StudioError("ENTITY_ALREADY_EXISTS", `Shot already exists in ${parent.code}: ${shot.code}`);
      }
      const episode = await this.findEpisodeById(parent.episodeId);
      if (!episode) throw new StudioError("PARENT_NOT_FOUND", `Episode not found: ${parent.episodeId}`);
      const relativePath = this.shotDocumentPath(episode.code, parent.code, shot.code);
      if (await this.storage.exists(relativePath)) throw new StudioError("ENTITY_ALREADY_EXISTS", `Shot path already exists: ${shot.code}`);
      await this.writeAuthoritative(relativePath, shotToDocument(shot));
      await this.rebuildIndexAfterWrite();
      return shot;
    });
  }

  async updateShot(idOrCode: string, expectedVersion: number, changes: ShotChanges, updatedAt: string): Promise<Shot> {
    return this.withProjectLock(async () => {
      const current = await this.getShot(idOrCode);
      checkVersion(current.version, expectedVersion, current.id);
      const updated = updateTimestamp(nextVersion(current, changes, updatedAt), current.updatedAt);
      const scene = await this.findSceneById(current.sceneId);
      if (!scene) throw new StudioError("PARENT_NOT_FOUND", `Scene not found: ${current.sceneId}`);
      const episode = await this.findEpisodeById(scene.episodeId);
      if (!episode) throw new StudioError("PARENT_NOT_FOUND", `Episode not found: ${scene.episodeId}`);
      await this.writeAuthoritative(this.shotDocumentPath(episode.code, scene.code, current.code), shotToDocument(updated));
      await this.rebuildIndexAfterWrite();
      return updated;
    });
  }

  async getShot(idOrCode: string, sceneIdOrCode?: string): Promise<Shot> {
    const scenes = sceneIdOrCode ? [await this.getScene(sceneIdOrCode)] : await this.allScenes();
    const matches: Shot[] = [];
    for (const scene of scenes) {
      for (const shot of await this.listShots(scene.id)) {
        if (shot.id === idOrCode || shot.code === idOrCode) matches.push(shot);
      }
    }
    return uniqueMatch(matches, "shot", idOrCode);
  }

  async listShots(sceneIdOrCode: string): Promise<Shot[]> {
    const parent = await this.getScene(sceneIdOrCode);
    const episode = await this.findEpisodeById(parent.episodeId);
    if (!episode) throw new StudioError("PARENT_NOT_FOUND", `Episode not found: ${parent.episodeId}`);
    const shotRoot = joinRelative(this.initialSnapshot.metadata.episodesRootPath, episode.code, "scenes", parent.code, "shots");
    const directories = await this.childDirectories(shotRoot);
    const shots: Shot[] = [];
    for (const directory of directories) {
      const code = path.posix.basename(directory);
      if (!isSafeEntityCode(code)) continue;
      const documentPath = this.shotDocumentPath(episode.code, parent.code, code);
      if (!(await this.storage.exists(documentPath))) continue;
      const shot = await this.readShot(documentPath);
      if (shot.code !== code || shot.sceneId !== parent.id) throw invalidDocument(documentPath, "Shot identity/parent does not match its location");
      shots.push(shot);
    }
    return shots.sort((left, right) => left.order - right.order || compareText(left.code, right.code));
  }

  async rebuildIndex(): Promise<void> {
    await this.withProjectLock(async () => this.buildAndReplaceProjection());
  }

  async close(): Promise<void> {
    // SQLite connections are scoped to individual operations and are closed before return.
  }

  private async rebuildIndexAfterWrite(): Promise<void> {
    await this.buildAndReplaceProjection();
  }

  private async buildAndReplaceProjection(): Promise<void> {
      const snapshot = await this.reader.open();
    const documents = await this.discoverAuthoritativeDocuments(snapshot.metadata.episodesRootPath);
    const timestamp = validUtc(this.clock());
    const sourceTexts = new Map<RelativeProjectPath, string>();
    for (const sourcePath of [
      toRelativeProjectPath("project.sds.json"),
      snapshot.metadata.canonManifestPath,
      snapshot.metadata.assetRegistryPath,
      toRelativeProjectPath(".studio/aliases.json"),
      toRelativeProjectPath("05_AUDIO/VOICES/voice-registry.json"),
      ...documents.map((document) => document.sourcePath),
    ]) {
      if (await this.storage.exists(sourcePath)) sourceTexts.set(sourcePath, await this.storage.readText(sourcePath));
    }
    await this.storage.mkdir(toRelativeProjectPath(".studio"));
    const tempRelative = toRelativeProjectPath(`.studio/studio.db.build-${randomUUID()}`);
    const tempAbsolute = path.join(this.rootPath, ...tempRelative.split("/"));
    let database: DatabaseSync | undefined;
    try {
      database = new DatabaseSync(tempAbsolute);
      database.exec("PRAGMA foreign_keys = ON; PRAGMA journal_mode = DELETE;");
      database.exec(SQLITE_SCHEMA);
      database.exec("BEGIN IMMEDIATE;");
      this.populateProjection(database, snapshot, documents, sourceTexts, timestamp);
      database.exec("COMMIT;");
      const check = database.prepare("PRAGMA quick_check").get() as { quick_check: string } | undefined;
      if (check?.quick_check !== "ok") throw new Error(`SQLite quick_check failed: ${check?.quick_check ?? "no result"}`);
      database.close();
      database = undefined;
      await this.storage.replaceFileAtomic(tempRelative, DB_RELATIVE_PATH);
    } catch (error) {
      if (database) {
        try { database.exec("ROLLBACK;"); } catch { /* transaction may already be closed */ }
        database.close();
      }
      await rm(tempAbsolute, { force: true }).catch(() => undefined);
      throw new StudioError("SQLITE_PROJECTION_ERROR", "Could not rebuild SQLite projection", undefined, { cause: error });
    }
  }

  private populateProjection(
    database: DatabaseSync,
    snapshot: ProjectSnapshot,
    documents: SourceDocumentRow[],
    sourceTexts: Map<RelativeProjectPath, string>,
    indexedAt: string,
  ): void {
    const manifestText = sourceTexts.get(toRelativeProjectPath("project.sds.json"))!;
    const canonText = sourceTexts.get(snapshot.metadata.canonManifestPath)!;
    const assetsText = sourceTexts.get(snapshot.metadata.assetRegistryPath)!;
    const assetAliasPath = toRelativeProjectPath(".studio/aliases.json");
    const voicePath = toRelativeProjectPath("05_AUDIO/VOICES/voice-registry.json");
    const assetAliasText = sourceTexts.get(assetAliasPath);
    const voiceText = sourceTexts.get(voicePath);
    const assetAliasHash = assetAliasText === undefined ? null : digest(assetAliasText);
    const voiceHash = voiceText === undefined ? null : digest(voiceText);
    const sourceHash = digest([
      digest(manifestText), digest(canonText), digest(assetsText), assetAliasHash ?? "", voiceHash ?? "",
      ...documents.map((document) => `${document.sourcePath}:${document.sourceHash}`),
    ].join("\n"));

    database.prepare(`INSERT INTO projection_meta(singleton_id, projection_schema_version, project_schema_version, last_rebuild_at, rebuild_status, source_fingerprint)
      VALUES (1, ?, ?, ?, 'SUCCEEDED', ?)`).run(PROJECTION_SCHEMA_VERSION, snapshot.metadata.schemaVersion, indexedAt, sourceHash);
    database.prepare(`INSERT INTO projects(id, name, format, schema_version, source_path, source_version, source_hash, indexed_at)
      VALUES (?, ?, 'SDS', ?, 'project.sds.json', ?, ?, ?)`).run("SDS_PROJECT", snapshot.metadata.name, snapshot.metadata.schemaVersion, snapshot.metadata.schemaVersion, digest(manifestText), indexedAt);

    const canonInsert = database.prepare(`INSERT INTO canon_chapters(chapter_id, status, active_canon, record_kind, record_path, source_path, source_version, source_hash, indexed_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`);
    for (const chapter of snapshot.canonChapters) canonInsert.run(
      chapter.chapterId, chapter.status, chapter.activeCanon ? 1 : 0, chapter.recordKind, chapter.path,
      snapshot.metadata.canonManifestPath, snapshot.metadata.schemaVersion, digest(canonText), indexedAt,
    );

    const assetInsert = database.prepare(`INSERT INTO assets(asset_id, display_name, type, canonical_status, local_path, source_path, source_version, source_hash, indexed_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`);
    for (const asset of snapshot.assets) assetInsert.run(
      asset.assetId, asset.displayName, asset.type, asset.canonicalStatus, asset.localPath,
      snapshot.metadata.assetRegistryPath, snapshot.metadata.schemaVersion, digest(assetsText), indexedAt,
    );

    const aliasInsert = database.prepare(`INSERT INTO asset_aliases(alias, canonical_asset_id, source_kind, source_path, source_version, source_hash, indexed_at)
      VALUES (?, ?, ?, ?, ?, ?, ?)`);
    for (const alias of snapshot.aliases) aliasInsert.run(
      alias.alias, alias.canonicalAssetId, alias.source,
      alias.source === "asset_record" ? snapshot.metadata.assetRegistryPath : assetAliasPath,
      snapshot.metadata.schemaVersion,
      alias.source === "asset_record" ? digest(assetsText) : assetAliasHash,
      indexedAt,
    );

    const voiceInsert = database.prepare(`INSERT INTO voice_assets(asset_id, status, scope, operational_path, source_path, source_version, source_hash, indexed_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)`);
    for (const voice of snapshot.voices) voiceInsert.run(
      voice.assetId, voice.status, voice.scope, voice.operationalPath, voicePath, snapshot.metadata.schemaVersion, voiceHash, indexedAt,
    );

    const episodeInsert = database.prepare(`INSERT INTO episodes(id, code, title, description, status, version, source_path, source_version, source_hash, indexed_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
    const sceneInsert = database.prepare(`INSERT INTO scenes(id, episode_id, code, title, description, status, entity_order, version, source_path, source_version, source_hash, indexed_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
    const shotInsert = database.prepare(`INSERT INTO shots(id, scene_id, code, description, status, entity_order, duration_ms, version, source_path, source_version, source_hash, indexed_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
    for (const row of documents) {
      const entity = row.entity;
      if ("durationMs" in entity) {
        shotInsert.run(entity.id, entity.sceneId, entity.code, entity.description, entity.status, entity.order, entity.durationMs, entity.version, row.sourcePath, row.sourceVersion, row.sourceHash, indexedAt);
      } else if ("episodeId" in entity) {
        sceneInsert.run(entity.id, entity.episodeId, entity.code, entity.title, entity.description, entity.status, entity.order, entity.version, row.sourcePath, row.sourceVersion, row.sourceHash, indexedAt);
      } else {
        episodeInsert.run(entity.id, entity.code, entity.title, entity.description, entity.status, entity.version, row.sourcePath, row.sourceVersion, row.sourceHash, indexedAt);
      }
    }
  }

  private async discoverAuthoritativeDocuments(episodesRoot: RelativeProjectPath): Promise<SourceDocumentRow[]> {
    const rows: SourceDocumentRow[] = [];
    const episodeDirectories = await this.childDirectories(episodesRoot);
    for (const episodeDirectory of episodeDirectories) {
      const episodeCode = path.posix.basename(episodeDirectory);
      if (!isSafeEntityCode(episodeCode)) continue;
      const episodePath = this.episodeDocumentPath(episodeCode);
      if (!(await this.storage.exists(episodePath))) continue;
      const episode = await this.readEpisode(episodePath);
      if (episode.code !== episodeCode) throw invalidDocument(episodePath, "Episode code does not match its folder");
      rows.push(await this.makeSourceRow(episode, episodePath));

      const scenesRoot = joinRelative(episodesRoot, episodeCode, "scenes");
      for (const sceneDirectory of await this.childDirectories(scenesRoot)) {
        const sceneCode = path.posix.basename(sceneDirectory);
        if (!isSafeEntityCode(sceneCode)) continue;
        const scenePath = this.sceneDocumentPath(episodeCode, sceneCode);
        if (!(await this.storage.exists(scenePath))) continue;
        const scene = await this.readScene(scenePath);
        if (scene.code !== sceneCode || scene.episodeId !== episode.id) throw invalidDocument(scenePath, "Scene identity/parent does not match its location");
        rows.push(await this.makeSourceRow(scene, scenePath));

        const shotsRoot = joinRelative(episodesRoot, episodeCode, "scenes", sceneCode, "shots");
        for (const shotDirectory of await this.childDirectories(shotsRoot)) {
          const shotCode = path.posix.basename(shotDirectory);
          if (!isSafeEntityCode(shotCode)) continue;
          const shotPath = this.shotDocumentPath(episodeCode, sceneCode, shotCode);
          if (!(await this.storage.exists(shotPath))) continue;
          const shot = await this.readShot(shotPath);
          if (shot.code !== shotCode || shot.sceneId !== scene.id) throw invalidDocument(shotPath, "Shot identity/parent does not match its location");
          rows.push(await this.makeSourceRow(shot, shotPath));
        }
      }
    }
    return rows.sort((left, right) => compareText(left.sourcePath, right.sourcePath));
  }

  private async makeSourceRow(entity: Episode | Scene | Shot, sourcePath: RelativeProjectPath): Promise<SourceDocumentRow> {
    const text = await this.storage.readText(sourcePath);
    return { entity, sourcePath, sourceHash: digest(text), sourceVersion: "1.0" };
  }

  private async childDirectories(relativePath: RelativeProjectPath): Promise<RelativeProjectPath[]> {
    if (!(await this.storage.exists(relativePath))) return [];
    const entries = await this.storage.list(relativePath);
    const directories: RelativeProjectPath[] = [];
    for (const entry of entries) if ((await this.storage.stat(entry)).isDirectory) directories.push(entry);
    return directories;
  }

  private async allScenes(): Promise<Scene[]> {
    const result: Scene[] = [];
    for (const episode of await this.listEpisodes()) result.push(...await this.listScenes(episode.id));
    return result;
  }

  private async findEpisodeById(id: string): Promise<Episode | undefined> {
    return (await this.listEpisodes()).find((episode) => episode.id === id);
  }

  private async findSceneById(id: string): Promise<Scene | undefined> {
    return (await this.allScenes()).find((scene) => scene.id === id);
  }

  private async readEpisode(sourcePath: RelativeProjectPath): Promise<Episode> {
    const document = await this.readDocument(sourcePath, episodeDocumentSchema);
    return {
      id: document.id, code: document.code, title: document.title, description: document.description,
      status: document.status, version: document.version, createdAt: document.created_at, updatedAt: document.updated_at,
      ...(document.adaptation_breakdown ? { adaptationBreakdown: document.adaptation_breakdown } : {}),
    };
  }

  private async readScene(sourcePath: RelativeProjectPath): Promise<Scene> {
    const document = await this.readDocument(sourcePath, sceneDocumentSchema);
    return {
      id: document.id, episodeId: document.episode_id, code: document.code, title: document.title,
      description: document.description, status: document.status, order: document.order,
      version: document.version, createdAt: document.created_at, updatedAt: document.updated_at,
      ...(document.dramatic_purpose !== undefined ? { dramaticPurpose: document.dramatic_purpose } : {}),
      ...(document.narrative_origin_node_id !== undefined ? { narrativeOriginNodeId: document.narrative_origin_node_id } : {}),
      ...(document.screenplay !== undefined ? { screenplay: document.screenplay } : {}),
    };
  }

  private async readShot(sourcePath: RelativeProjectPath): Promise<Shot> {
    const document = await this.readDocument(sourcePath, shotDocumentSchema);
    return {
      id: document.id, sceneId: document.scene_id, code: document.code, description: document.description,
      status: document.status, order: document.order, durationMs: document.duration_ms,
      version: document.version, createdAt: document.created_at, updatedAt: document.updated_at,
    };
  }

  private async readDocument<T>(sourcePath: RelativeProjectPath, schema: { safeParse(value: unknown): { success: true; data: T } | { success: false; error: { message: string } } }): Promise<T> {
    let parsedJson: unknown;
    try { parsedJson = JSON.parse(await this.storage.readText(sourcePath)) as unknown; }
    catch (cause) { throw invalidDocument(sourcePath, "JSON could not be parsed", cause); }
    const result = schema.safeParse(parsedJson);
    if (!result.success) throw invalidDocument(sourcePath, result.error.message);
    return result.data;
  }

  private async writeAuthoritative(relativePath: RelativeProjectPath, document: unknown): Promise<void> {
    const text = `${JSON.stringify(document, null, 2)}\n`;
    try {
      const parsed = JSON.parse(text) as Record<string, unknown>;
      const entityType = parsed.entity_type;
      const result = entityType === "episode" ? episodeDocumentSchema.safeParse(parsed)
        : entityType === "scene" ? sceneDocumentSchema.safeParse(parsed)
          : shotDocumentSchema.safeParse(parsed);
      if (!result.success) throw invalidDocument(relativePath, result.error.message);
      await this.storage.writeTextAtomic(relativePath, text);
    } catch (error) {
      if (error instanceof StudioError || error instanceof Error && error.name === "ProjectOpenError") throw error;
      throw invalidDocument(relativePath, "Could not serialize authoritative document", error);
    }
  }

  private episodeDocumentPath(code: string): RelativeProjectPath {
    return joinRelative(this.initialSnapshot.metadata.episodesRootPath, code, "episode.json");
  }

  private sceneDocumentPath(episodeCode: string, sceneCode: string): RelativeProjectPath {
    return joinRelative(this.initialSnapshot.metadata.episodesRootPath, episodeCode, "scenes", sceneCode, "scene.json");
  }

  private shotDocumentPath(episodeCode: string, sceneCode: string, shotCode: string): RelativeProjectPath {
    return joinRelative(this.initialSnapshot.metadata.episodesRootPath, episodeCode, "scenes", sceneCode, "shots", shotCode, "shot.json");
  }

  private async withProjectLock<T>(operation: () => Promise<T>): Promise<T> {
    const key = path.resolve(this.rootPath).toLocaleLowerCase();
    const previous = dbPathLock.get(key) ?? Promise.resolve();
    let release!: () => void;
    const current = new Promise<void>((resolve) => { release = resolve; });
    const queued = previous.then(() => current);
    dbPathLock.set(key, queued);
    await previous;
    try { return await operation(); }
    finally {
      release();
      if (dbPathLock.get(key) === queued) dbPathLock.delete(key);
    }
  }
}

const SQLITE_SCHEMA = `
CREATE TABLE projection_meta (
  singleton_id INTEGER PRIMARY KEY CHECK(singleton_id = 1),
  projection_schema_version TEXT NOT NULL,
  project_schema_version TEXT NOT NULL,
  last_rebuild_at TEXT NOT NULL,
  rebuild_status TEXT NOT NULL,
  source_fingerprint TEXT NOT NULL
);
CREATE TABLE projects (
  id TEXT PRIMARY KEY, name TEXT NOT NULL, format TEXT NOT NULL, schema_version TEXT NOT NULL,
  source_path TEXT NOT NULL, source_version TEXT NOT NULL, source_hash TEXT NOT NULL, indexed_at TEXT NOT NULL
);
CREATE TABLE canon_chapters (
  chapter_id TEXT PRIMARY KEY, status TEXT NOT NULL, active_canon INTEGER NOT NULL, record_kind TEXT NOT NULL,
  record_path TEXT NOT NULL, source_path TEXT NOT NULL, source_version TEXT NOT NULL, source_hash TEXT NOT NULL, indexed_at TEXT NOT NULL
);
CREATE TABLE assets (
  asset_id TEXT PRIMARY KEY, display_name TEXT NOT NULL, type TEXT NOT NULL, canonical_status TEXT NOT NULL, local_path TEXT,
  source_path TEXT NOT NULL, source_version TEXT NOT NULL, source_hash TEXT NOT NULL, indexed_at TEXT NOT NULL
);
CREATE TABLE asset_aliases (
  alias TEXT NOT NULL, canonical_asset_id TEXT NOT NULL, source_kind TEXT NOT NULL, source_path TEXT NOT NULL,
  source_version TEXT NOT NULL, source_hash TEXT, indexed_at TEXT NOT NULL, PRIMARY KEY(alias, canonical_asset_id)
);
CREATE TABLE voice_assets (
  asset_id TEXT PRIMARY KEY, status TEXT NOT NULL, scope TEXT, operational_path TEXT,
  source_path TEXT NOT NULL, source_version TEXT NOT NULL, source_hash TEXT, indexed_at TEXT NOT NULL
);
CREATE TABLE episodes (
  id TEXT PRIMARY KEY, code TEXT NOT NULL UNIQUE, title TEXT, description TEXT, status TEXT NOT NULL, version INTEGER NOT NULL,
  source_path TEXT NOT NULL, source_version TEXT NOT NULL, source_hash TEXT NOT NULL, indexed_at TEXT NOT NULL
);
CREATE TABLE scenes (
  id TEXT PRIMARY KEY, episode_id TEXT NOT NULL, code TEXT NOT NULL, title TEXT, description TEXT, status TEXT NOT NULL,
  entity_order INTEGER NOT NULL, version INTEGER NOT NULL, source_path TEXT NOT NULL, source_version TEXT NOT NULL,
  source_hash TEXT NOT NULL, indexed_at TEXT NOT NULL, UNIQUE(episode_id, code), FOREIGN KEY(episode_id) REFERENCES episodes(id)
);
CREATE TABLE shots (
  id TEXT PRIMARY KEY, scene_id TEXT NOT NULL, code TEXT NOT NULL, description TEXT NOT NULL, status TEXT NOT NULL,
  entity_order INTEGER NOT NULL, duration_ms INTEGER, version INTEGER NOT NULL, source_path TEXT NOT NULL,
  source_version TEXT NOT NULL, source_hash TEXT NOT NULL, indexed_at TEXT NOT NULL,
  UNIQUE(scene_id, code), FOREIGN KEY(scene_id) REFERENCES scenes(id)
);
CREATE INDEX scenes_order_idx ON scenes(episode_id, entity_order);
CREATE INDEX shots_order_idx ON shots(scene_id, entity_order);
`;

function joinRelative(...parts: string[]): RelativeProjectPath {
  return toRelativeProjectPath(path.posix.join(...parts.map((part) => part.replaceAll("\\", "/"))));
}

function ensureCode(code: string): void {
  if (!isSafeEntityCode(code)) throw new StudioError("INVALID_ENTITY_CODE", `Invalid production code: ${code}`);
}

function checkVersion(actual: number, expected: number, id: string): void {
  if (actual !== expected) throw new StudioError("VERSION_CONFLICT", `Version conflict for ${id}`, { expected: `${expected}`, actual: `${actual}` });
}

function updateTimestamp<T extends { updatedAt: string }>(entity: T, previous: string): T {
  const requested = Date.parse(entity.updatedAt);
  const minimum = Date.parse(previous) + 1;
  return { ...entity, updatedAt: new Date(Math.max(requested, minimum)).toISOString() };
}

function validUtc(value: string): string {
  if (!value.endsWith("Z") || !Number.isFinite(Date.parse(value))) throw new Error("Clock must return a UTC ISO-8601 timestamp");
  return value;
}

function uniqueMatch<T>(matches: T[], type: string, key: string): T {
  if (matches.length === 0) throw new StudioError("ENTITY_NOT_FOUND", `${type} not found: ${key}`);
  if (matches.length > 1) throw new StudioError("ENTITY_NOT_FOUND", `${type} reference is ambiguous; use its internal ID: ${key}`);
  return matches[0]!;
}

function invalidDocument(path: RelativeProjectPath, message: string, cause?: unknown): StudioError {
  return new StudioError("INVALID_AUTHORITATIVE_DOCUMENT", `${path}: ${message}`, { path }, cause === undefined ? undefined : { cause });
}

function digest(value: string): string {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

function episodeToDocument(entity: Episode) {
  return {
    schema_version: "1.0", entity_type: "episode", id: entity.id, code: entity.code,
    title: entity.title, description: entity.description, status: entity.status, version: entity.version,
    created_at: entity.createdAt, updated_at: entity.updatedAt,
    ...(entity.adaptationBreakdown ? { adaptation_breakdown: entity.adaptationBreakdown } : {}),
  };
}

function sceneToDocument(entity: Scene) {
  return {
    schema_version: "1.0", entity_type: "scene", id: entity.id, episode_id: entity.episodeId,
    code: entity.code, title: entity.title, description: entity.description, status: entity.status,
    order: entity.order, version: entity.version, created_at: entity.createdAt, updated_at: entity.updatedAt,
    ...(entity.dramaticPurpose !== undefined ? { dramatic_purpose: entity.dramaticPurpose } : {}),
    ...(entity.narrativeOriginNodeId !== undefined ? { narrative_origin_node_id: entity.narrativeOriginNodeId } : {}),
    ...(entity.screenplay !== undefined ? { screenplay: entity.screenplay } : {}),
  };
}

function shotToDocument(entity: Shot) {
  return {
    schema_version: "1.0", entity_type: "shot", id: entity.id, scene_id: entity.sceneId,
    code: entity.code, description: entity.description, status: entity.status, order: entity.order,
    duration_ms: entity.durationMs, version: entity.version, created_at: entity.createdAt, updated_at: entity.updatedAt,
  };
}

function compareText(left: string, right: string): number { return left < right ? -1 : left > right ? 1 : 0; }

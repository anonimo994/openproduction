import { StudioError } from "./errors.js";
import type {
  CreateEpisodeInput,
  CreateSceneInput,
  CreateShotInput,
  EpisodeChanges,
  ProductionStore,
  SceneChanges,
  ShotChanges,
} from "./ports/production-store.js";
import {
  createEpisode as makeEpisode,
  createScene as makeScene,
  createShot as makeShot,
  isSafeEntityCode,
  productionStatuses,
  type Episode,
  type Scene,
  type Shot,
} from "../domain/production-entities.js";

export type ProjectAccessMode = "READ_ONLY" | "READ_WRITE";
export type ProductionServiceOptions = {
  mode: ProjectAccessMode;
  store: ProductionStore;
  idGenerator?: () => string;
  clock?: () => string;
};

export class ProductionService {
  private readonly idGenerator: () => string;
  private readonly clock: () => string;

  constructor(private readonly options: ProductionServiceOptions) {
    this.idGenerator = options.idGenerator ?? (() => globalThis.crypto.randomUUID());
    this.clock = options.clock ?? (() => new Date().toISOString());
  }

  async createEpisode(input: CreateEpisodeInput): Promise<Episode> {
    this.assertWritable();
    validateCode(input.code);
    const now = this.now();
    return this.options.store.createEpisode(makeEpisode({
      id: this.idGenerator(),
      code: input.code,
      title: input.title ?? null,
      description: input.description ?? null,
      status: input.status ?? "DRAFT",
      ...(input.adaptationBreakdown ? { adaptationBreakdown: input.adaptationBreakdown } : {}),
      createdAt: now,
      updatedAt: now,
    }));
  }

  async updateEpisode(idOrCode: string, expectedVersion: number, changes: EpisodeChanges): Promise<Episode> {
    this.assertWritable();
    return this.options.store.updateEpisode(idOrCode, expectedVersion, changes, this.now());
  }

  getEpisode(idOrCode: string): Promise<Episode> { return this.options.store.getEpisode(idOrCode); }
  listEpisodes(): Promise<Episode[]> { return this.options.store.listEpisodes(); }

  async createScene(input: CreateSceneInput): Promise<Scene> {
    this.assertWritable();
    validateCode(input.code);
    validateOrder(input.order);
    const now = this.now();
    return this.options.store.createScene(makeScene({
      id: this.idGenerator(),
      episodeId: input.episodeId,
      code: input.code,
      title: input.title ?? null,
      description: input.description ?? null,
      status: input.status ?? "DRAFT",
      order: input.order,
      ...(input.dramaticPurpose !== undefined ? { dramaticPurpose: input.dramaticPurpose } : {}),
      ...(input.narrativeOriginNodeId !== undefined ? { narrativeOriginNodeId: input.narrativeOriginNodeId } : {}),
      createdAt: now,
      updatedAt: now,
    }));
  }

  async updateScene(idOrCode: string, expectedVersion: number, changes: SceneChanges): Promise<Scene> {
    this.assertWritable();
    if (changes.order !== undefined) validateOrder(changes.order);
    if (changes.status !== undefined) validateStatus(changes.status);
    return this.options.store.updateScene(idOrCode, expectedVersion, changes, this.now());
  }

  getScene(idOrCode: string, episodeIdOrCode?: string): Promise<Scene> { return this.options.store.getScene(idOrCode, episodeIdOrCode); }
  listScenes(episodeIdOrCode: string): Promise<Scene[]> { return this.options.store.listScenes(episodeIdOrCode); }

  async createShot(input: CreateShotInput): Promise<Shot> {
    this.assertWritable();
    validateCode(input.code);
    validateOrder(input.order);
    if (input.durationMs !== undefined && input.durationMs !== null && (!Number.isInteger(input.durationMs) || input.durationMs < 0)) {
      throw new StudioError("INVALID_AUTHORITATIVE_DOCUMENT", "durationMs must be a non-negative integer or null");
    }
    const now = this.now();
    return this.options.store.createShot(makeShot({
      id: this.idGenerator(),
      sceneId: input.sceneId,
      code: input.code,
      description: input.description,
      status: input.status ?? "DRAFT",
      order: input.order,
      durationMs: input.durationMs ?? null,
      createdAt: now,
      updatedAt: now,
    }));
  }

  async updateShot(idOrCode: string, expectedVersion: number, changes: ShotChanges): Promise<Shot> {
    this.assertWritable();
    if (changes.order !== undefined) validateOrder(changes.order);
    if (changes.durationMs !== undefined && changes.durationMs !== null && (!Number.isInteger(changes.durationMs) || changes.durationMs < 0)) {
      throw new StudioError("INVALID_AUTHORITATIVE_DOCUMENT", "durationMs must be a non-negative integer or null");
    }
    if (changes.status !== undefined) validateStatus(changes.status);
    return this.options.store.updateShot(idOrCode, expectedVersion, changes, this.now());
  }

  getShot(idOrCode: string, sceneIdOrCode?: string): Promise<Shot> { return this.options.store.getShot(idOrCode, sceneIdOrCode); }
  listShots(sceneIdOrCode: string): Promise<Shot[]> { return this.options.store.listShots(sceneIdOrCode); }

  async rebuildProjectIndex(): Promise<void> {
    this.assertWritable();
    await this.options.store.rebuildIndex();
  }

  close(): Promise<void> { return this.options.store.close(); }

  private assertWritable(): void {
    if (this.options.mode !== "READ_WRITE") {
      throw new StudioError("PROJECT_NOT_WRITABLE", "This project session was opened READ_ONLY");
    }
  }

  private now(): string {
    const value = this.clock();
    if (!Number.isFinite(Date.parse(value)) || !value.endsWith("Z")) {
      throw new StudioError("INVALID_AUTHORITATIVE_DOCUMENT", "Clock must return a UTC ISO-8601 timestamp");
    }
    return value;
  }
}

function validateCode(code: string): void {
  if (!isSafeEntityCode(code)) {
    throw new StudioError("INVALID_ENTITY_CODE", `Invalid production code: ${code}`);
  }
}

function validateOrder(order: number): void {
  if (!Number.isInteger(order) || order < 0) {
    throw new StudioError("INVALID_AUTHORITATIVE_DOCUMENT", "order must be a non-negative integer");
  }
}

function validateStatus(status: string): void {
  if (!(productionStatuses as readonly string[]).includes(status)) {
    throw new StudioError("INVALID_AUTHORITATIVE_DOCUMENT", `Unsupported production status: ${status}`);
  }
}

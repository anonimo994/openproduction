import type { Episode, ProductionStatus, Scene, Shot } from "../../domain/production-entities.js";

export type EpisodeChanges = Partial<Pick<Episode, "title" | "description" | "status" | "adaptationBreakdown">>;
export type SceneChanges = Partial<Pick<Scene, "title" | "description" | "status" | "order" | "dramaticPurpose" | "narrativeOriginNodeId" | "screenplay">>;
export type ShotChanges = Partial<Pick<Shot, "description" | "status" | "order" | "durationMs">>;

export interface ProductionStore {
  createEpisode(episode: Episode): Promise<Episode>;
  updateEpisode(idOrCode: string, expectedVersion: number, changes: EpisodeChanges, updatedAt: string): Promise<Episode>;
  getEpisode(idOrCode: string): Promise<Episode>;
  listEpisodes(): Promise<Episode[]>;
  createScene(scene: Scene): Promise<Scene>;
  updateScene(idOrCode: string, expectedVersion: number, changes: SceneChanges, updatedAt: string): Promise<Scene>;
  getScene(idOrCode: string, episodeIdOrCode?: string): Promise<Scene>;
  listScenes(episodeIdOrCode: string): Promise<Scene[]>;
  createShot(shot: Shot): Promise<Shot>;
  updateShot(idOrCode: string, expectedVersion: number, changes: ShotChanges, updatedAt: string): Promise<Shot>;
  getShot(idOrCode: string, sceneIdOrCode?: string): Promise<Shot>;
  listShots(sceneIdOrCode: string): Promise<Shot[]>;
  rebuildIndex(): Promise<void>;
  close(): Promise<void>;
}

export type CreateEpisodeInput = {
  code: string;
  title?: string | null;
  description?: string | null;
  status?: ProductionStatus;
  adaptationBreakdown?: Episode["adaptationBreakdown"];
};

export type CreateSceneInput = {
  episodeId: string;
  code: string;
  title?: string | null;
  description?: string | null;
  status?: ProductionStatus;
  order: number;
  dramaticPurpose?: string | null;
  narrativeOriginNodeId?: string | null;
};

export type CreateShotInput = {
  sceneId: string;
  code: string;
  description: string;
  status?: ProductionStatus;
  order: number;
  durationMs?: number | null;
};

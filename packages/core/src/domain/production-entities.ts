export const productionStatuses = ["DRAFT", "ACTIVE", "ARCHIVED"] as const;
export type ProductionStatus = (typeof productionStatuses)[number];

export type AdaptationBreakdownLink = { projectId: string; workId: string; strategyId: string; editorialWorkId: string };

export type Episode = {
  id: string;
  code: string;
  title: string | null;
  description: string | null;
  status: ProductionStatus;
  version: number;
  createdAt: string;
  updatedAt: string;
  adaptationBreakdown?: { link: AdaptationBreakdownLink; episodeNumber: number; sourceNodeIds: string[] };
};

export type ScreenplayBlock = { type: "ACTION" | "CHARACTER" | "DIALOGUE" | "PARENTHETICAL"; text: string };
export type SceneScreenplay = { heading: string; blocks: ScreenplayBlock[]; estimatedDurationSeconds: number | null };

export type Scene = {
  id: string;
  episodeId: string;
  code: string;
  title: string | null;
  description: string | null;
  status: ProductionStatus;
  order: number;
  version: number;
  createdAt: string;
  updatedAt: string;
  dramaticPurpose?: string | null;
  narrativeOriginNodeId?: string | null;
  screenplay?: SceneScreenplay;
};

export type Shot = {
  id: string;
  sceneId: string;
  code: string;
  description: string;
  status: ProductionStatus;
  order: number;
  durationMs: number | null;
  version: number;
  createdAt: string;
  updatedAt: string;
};

export type CreateEpisodeData = Pick<Episode, "id" | "code" | "title" | "description" | "status" | "createdAt" | "updatedAt" | "adaptationBreakdown">;
export type CreateSceneData = Pick<Scene, "id" | "episodeId" | "code" | "title" | "description" | "status" | "order" | "createdAt" | "updatedAt" | "dramaticPurpose" | "narrativeOriginNodeId">;
export type CreateShotData = Pick<Shot, "id" | "sceneId" | "code" | "description" | "status" | "order" | "durationMs" | "createdAt" | "updatedAt">;

export function createEpisode(data: CreateEpisodeData): Episode {
  return { ...data, version: 1 };
}

export function createScene(data: CreateSceneData): Scene {
  return { ...data, version: 1 };
}

export function createShot(data: CreateShotData): Shot {
  return { ...data, version: 1 };
}

export function nextVersion<T extends { version: number; createdAt: string; updatedAt: string }>(
  current: T,
  changes: Partial<Omit<T, "id" | "version" | "createdAt" | "updatedAt">>,
  updatedAt: string,
): T {
  return { ...current, ...changes, version: current.version + 1, createdAt: current.createdAt, updatedAt };
}

export function isSafeEntityCode(code: string): boolean {
  const windowsDeviceName = /^(CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])$/.test(code);
  return /^[A-Z][A-Z0-9_-]{0,31}$/.test(code) && !windowsDeviceName && !code.includes("..") && !/[\\/\u0000-\u001f\u007f]/.test(code);
}

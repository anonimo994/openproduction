import { createHash } from "node:crypto";
import { ProductionService, type ProjectAccessMode } from "../application/production-service.js";
import type { ProjectSnapshot } from "../domain/model.js";
import { LegacySdsProjectAdapter, NativeVertoriaProjectAdapter } from "./sds/legacy-sds-project-adapter.js";
import { LocalProjectStorage } from "./storage/local-project-storage.js";
import { LocalProductionRepository } from "./production/local-production-repository.js";
import { LocalSourceLibrary } from "./sources/local-source-library.js";
import { ProjectDiscoveryStore } from "./project-discovery-store.js";
import { NarrativeEntityStore } from "./narrative-entity-store.js";
import { NarrativeCanonReviewStore } from "./narrative-canon-review-store.js";
import type { RelativeProjectPath } from "../domain/model.js";
import type { ProjectFileStat } from "../application/ports/project-storage.js";
import { ProjectBibleStore } from "./project-bible-store.js";
import { AdaptationStrategyStore } from "./adaptation-strategy-store.js";
import { NarrativeIdentityStore } from "./narrative-identity-store.js";
import { NarrativeIdentityService } from "../application/narrative-identity-service.js";
import { NarrativeTimelineStore } from "./narrative-timeline-store.js";
import { detectProjectKind } from "./project-kind.js";
import { ProjectOpenError } from "../application/errors.js";
import { AdoptExistingNarrativeSources, type ExistingNarrativeSourceReference } from "../application/adopt-existing-narrative-sources.js";
import type { NarrativeReasoningProvider } from "../application/narrative-fact-ai.js";

export type OpenLocalProjectOptions = {
  mode: ProjectAccessMode;
  idGenerator?: () => string;
  clock?: () => string;
  narrativeReasoningProvider?: NarrativeReasoningProvider;
};

export type LocalProjectSession = {
  snapshot: ProjectSnapshot;
  mode: ProjectAccessMode;
  production: ProductionService;
  sources: LocalSourceLibrary;
  existingNarrativeSources: AdoptExistingNarrativeSources;
  discovery: ProjectDiscoveryStore;
  entities: NarrativeEntityStore;
  narrativeCanon: NarrativeCanonReviewStore;
  projectBible: ProjectBibleStore;
  adaptationStrategy: AdaptationStrategyStore;
  narrativeIdentities: NarrativeIdentityService;
  narrativeTimeline: NarrativeTimelineStore;
  readBytes(relativePath: RelativeProjectPath): Promise<Uint8Array>;
  readText(relativePath: RelativeProjectPath): Promise<string>;
  exists(relativePath: RelativeProjectPath): Promise<boolean>;
  list(relativePath: RelativeProjectPath): Promise<RelativeProjectPath[]>;
  stat(relativePath: RelativeProjectPath): Promise<ProjectFileStat>;
  close(): Promise<void>;
};

export async function openLocalProject(projectRoot: string, options: OpenLocalProjectOptions): Promise<LocalProjectSession> {
  const storage = new LocalProjectStorage(projectRoot);
  const projectKind = await detectProjectKind(projectRoot);
  if (projectKind === "UNSUPPORTED") {
    throw new ProjectOpenError("UNSUPPORTED_PROJECT", "This folder does not contain a supported Vertoria-native or legacy SDS project descriptor");
  }
  const adapter = projectKind === "NATIVE_VERTORIA"
    ? new NativeVertoriaProjectAdapter(storage)
    : new LegacySdsProjectAdapter(storage);
  const snapshot = await adapter.open();
  const mode = projectKind === "NATIVE_VERTORIA" ? options.mode : "READ_ONLY";
  const repository = new LocalProductionRepository(projectRoot, storage, snapshot, options.clock, adapter);
  if (mode === "READ_WRITE") await repository.rebuildIndex();
  const production = new ProductionService({
    mode,
    store: repository,
    ...(options.idGenerator ? { idGenerator: options.idGenerator } : {}),
    ...(options.clock ? { clock: options.clock } : {}),
  });
  const sources = new LocalSourceLibrary(projectRoot, options.clock);
  const existingNarrativeSources = new AdoptExistingNarrativeSources(sources);
  const discovery = new ProjectDiscoveryStore(projectRoot, sources, options.clock);
  const entities = new NarrativeEntityStore(projectRoot, sources, discovery, snapshot, options.clock);
  const narrativeCanon = new NarrativeCanonReviewStore(projectRoot, snapshot, sources, discovery, entities, options.clock, options.narrativeReasoningProvider);
  const projectBible = new ProjectBibleStore(projectRoot, discovery, entities, narrativeCanon, options.clock);
  const adaptationStrategy = new AdaptationStrategyStore(projectRoot, discovery, entities, narrativeCanon, projectBible, options.clock);
  const narrativeIdentityProjectId = snapshot.metadata.projectId ?? `legacy-${createHash("sha256").update(snapshot.metadata.name).digest("hex").slice(0, 16)}`;
  const narrativeIdentityStore = new NarrativeIdentityStore(projectRoot, narrativeIdentityProjectId, mode);
  const narrativeIdentities = new NarrativeIdentityService(narrativeIdentityStore, entities, discovery, snapshot, options.idGenerator, options.clock);
  const narrativeTimeline = new NarrativeTimelineStore(projectRoot, narrativeIdentityProjectId, mode, options.clock, options.idGenerator);
  return {
    snapshot,
    mode,
    production,
    sources,
    existingNarrativeSources,
    discovery,
    entities,
    narrativeCanon,
    projectBible,
    adaptationStrategy,
    narrativeIdentities,
    narrativeTimeline,
    readBytes: (relativePath) => storage.readBytes(relativePath),
    readText: (relativePath) => storage.readText(relativePath),
    exists: (relativePath) => storage.exists(relativePath),
    list: (relativePath) => storage.list(relativePath),
    stat: (relativePath) => storage.stat(relativePath),
    close: () => production.close(),
  };
}

export function legacyChapterSourceReferences(snapshot: ProjectSnapshot): ExistingNarrativeSourceReference[] {
  return snapshot.canonChapters.map((chapter) => ({
    identity: chapter.chapterId,
    displayName: chapter.chapterId,
    relativePath: chapter.path,
    status: chapter.status,
    canonStatus: chapter.canonStatus ?? chapter.status,
    activeCanon: chapter.activeCanon,
    recordKind: chapter.recordKind,
    ordinal: chapter.ordinal,
    canonManifestRelativePath: snapshot.metadata.canonManifestPath,
  }));
}

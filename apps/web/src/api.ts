import type { GenealogySemantics, NarrativeIdentity, NarrativeRelationship, RelationshipTypeDefinition } from "../../../packages/core/src/domain/narrative-identities.js";
import type { AdaptationShotLink } from "../../../packages/core/src/domain/video-generation.js";
export type NarrativeRelationshipSummary = Omit<NarrativeRelationship, "history">;

export type Mode = "READ_ONLY" | "READ_WRITE";
export type WritingDocument = { id: string; name: string; size: number; modifiedAt: number; etag: string; createdAt: string };
export type WritingDocumentVersion = { revision: number; revisionId: string; etag: string; size: number; savedAt: string; reason: "CREATE" | "SAVE" | "RESTORE"; restoredFromRevision?: number };
export type WritingDocumentVersionList = { currentRevision: number; currentEtag: string; versions: WritingDocumentVersion[] };
export type WritingLease = { leaseId: string; leaseToken: string; fencingToken: number; expiresAt: number };
export type EditorialDocumentStatus = "PENDING" | "IN_PROGRESS" | "IN_REVIEW" | "COMPLETED";
export type EditorialUnitType = "FOLDER" | "VOLUME" | "PART" | "CHAPTER" | "SCENE" | "FRAGMENT" | "DOCUMENT";
export type EditorialWork = { id: string; title: string; order: number; notes?: string; sourceWorkId?: string };
export type EditorialNode = { id: string; workId: string; parentId: string | null; kind: "GROUP" | "DOCUMENT"; title: string; order: number; notes?: string; unitType?: EditorialUnitType; documentId?: string; sourceDocumentId?: string };
export type WritingCollection = { schemaVersion: 1; revision: number; works: EditorialWork[]; nodes: EditorialNode[]; documentStatuses?: Record<string, EditorialDocumentStatus>; sourceLinkSummary?: { targetEditorialWorkId: string; linkedChapterCount: number; alreadyLinkedChapterCount: number; excludedChapterCount?: number; excludedChapters?: { sourceId: string; label: string; reason: string }[] } };
export type NarrativeIdentityView = NarrativeIdentity & { revisionTag: string };
export type ProjectSession = { id: string; stableProjectId: string; mode: Mode; metadata: { name: string; format: string } };
export type ProjectKind = "NATIVE_VERTORIA" | "LEGACY_SDS" | "UNSUPPORTED";
export type InspectedProject = { projectKind: ProjectKind; project: { name: string; format: string } };
export type RecentProject = { projectId: string; displayName: string; projectRoot: string; lastOpenedAt: string; projectKind: ProjectKind; availability: "AVAILABLE" | "MISSING" };
export type Summary = {
  project_identity: string;
  metadata: { name: string; format: string; created_at: string | null };
  schema_version: string;
  access_mode: Mode;
  counts: Record<string, number>;
  warnings: { code: string; message: string; severity: "INFO" | "WARNING" | "ERROR" }[];
};
export type CanonItem = { chapter_id: string; status: string; active_canon: boolean; record_kind: string; path: string };
export type CanonContent = { chapter_id: string; title: string; status: string; content: string };
export type Asset = { assetId: string; displayName: string; type: string; canonicalStatus: string; localPath: string | null; previewPath: string | null; aliases: string[]; referencePaths: string[]; sourceHashes?: Record<string,string>; originalFileNames?: string[]; resolved_from_alias?: string };
export type RecoveredVisual = { assetId: string; displayName: string; type: string; status: string; path: string; sha256: string; provenance: "MIGRATION_INVENTORY"; hashRelation: "MATCHES_REGISTERED_SOURCE" | "DIFFERS_FROM_REGISTERED_SOURCE" | "NO_REGISTERED_SOURCE_HASH"; available: boolean; aliases: string[] };
export type ReferenceFileChoice = { assetId: string; path: string; sha256: string };
export type EvoLinkVideoModel = import("../../../packages/core/src/domain/evolink-video.js").EvoLinkVideoModel;
export type EvoLinkVideoParameters = { duration: number; quality: string; aspectRatio: string; generateAudio: boolean };
export type EvoLinkVideoEstimate = { estimateId: string; modelId: string; estimatedCostUsd: number; currency: "USD"; priceUnit: string; pricingVersion: string; freshUntil: string; pricingScope: "public_default"; finalSettlementMayDiffer: true; warning: string; expiresInSeconds: number };
export type EvoLinkPreflightEstimate = Omit<EvoLinkVideoEstimate, "estimateId" | "expiresInSeconds">;
export type Voice = { assetId: string; status: string; scope: string | null; operationalPath: string | null };
export type Episode = { id: string; code: string; title: string | null; description: string | null; status: string; version: number; adaptationBreakdown?: { link: { projectId: string; workId: string; strategyId: string; editorialWorkId: string }; episodeNumber: number; sourceNodeIds: string[] } };
export type ScreenplayBlock = { type: "ACTION" | "CHARACTER" | "DIALOGUE" | "PARENTHETICAL"; text: string };
export type SceneScreenplay = { heading: string; blocks: ScreenplayBlock[]; estimatedDurationSeconds: number | null };
export type Scene = Episode & { episodeId: string; order: number; dramaticPurpose?: string | null; narrativeOriginNodeId?: string | null; screenplay?: SceneScreenplay };
export type Shot = Episode & { sceneId: string; order: number; durationMs: number | null };
export type ManualVideoShot={shotId:string;name?:string;prompt:string;referenceAssetId:string;referencePath:string;aspectRatio:"9:16"|"16:9";durationSeconds:number|null;label:"EXPERIMENTAL";createdAt:string;referenceAssetIds?:string[];referenceFiles?:ReferenceFileChoice[];modelId?:string;quality?:string;generateAudio?:boolean;adaptationLink?:AdaptationShotLink};
export type VideoGenerationJob={jobId:string;shotId:string;providerId:string;modelId:string;prompt:string;referenceAssetIds:string[];aspectRatio:string;durationSeconds:number|null;status:"QUEUED"|"RUNNING"|"COMPLETED_PENDING_IMPORT"|"SUCCEEDED"|"FAILED"|"CANCELLED"|"SUBMISSION_UNKNOWN";externalJobId?:string;resultUrl?:string;outputLocation?:string;parameters?:Record<string,unknown>;estimatedCostUsd?:number;actualCostUsd?:number;currency?:string;pricingVersion?:string;priceScope?:"public_default"|"account_quote"|"unknown";providerUsage?:unknown;createdAt:string;updatedAt:string;error?:string;executionKind:"SIMULATION"|"REAL";fixtureSource?:string};
export type EntityKind = "episode" | "scene" | "shot";
export type SourceDocument = { sourceId: string; displayName: string; originalFileName: string; format: "TXT" | "MARKDOWN" | "DOCX" | "PDF"; relativePath: string; byteSize: number; sha256: string; encoding: string | null; importedAt: string; provenance?: { kind: "LEGACY_CANON_CHAPTER"; legacyChapterId: string; legacyStatus: string; legacyCanonStatus: string; activeCanon: boolean; recordKind: "chapter" | "publication_copy"; ordinal: number; canonManifestRelativePath: string }; extraction?: { status: "NOT_REQUIRED" | "READY" | "NO_TEXT_LAYER" | "PASSWORD_PROTECTED" | "EXTRACTION_FAILED"; extractor: string; extractorVersion: string; extractedTextRelativePath?: string; pageLocatorsRelativePath?: string; extractedAt: string; pageCount?: number; paragraphCount?: number; characterCount?: number }; normalization?: { status: "NOT_NORMALIZED" | "READY" | "UNAVAILABLE" | "STALE" | "FAILED"; normalizationVersion: string; generatedAt: string; normalizedTextSha256?: string; blockCount?: number; characterCount?: number; unavailableReason?: string } };
export type SourceAdoptionPreview = { available: boolean; detected: number; alreadyRegistered: number; toAdopt: number };
export type SourceAdoptionResult = SourceAdoptionPreview & { adopted: number; sourceIds: string[] };
export type SourcePreview = { sourceId: string; content: string; truncated: boolean };
export type NormalizedSourceView = { sourceId: string; status: "NOT_NORMALIZED" | "READY" | "UNAVAILABLE" | "STALE" | "FAILED"; content?: string; truncated?: boolean; normalization?: SourceDocument["normalization"]; structure?: { blocks: { blockId: string; ordinal: number; kind: "HEADING" | "PARAGRAPH" | "TEXT_BLOCK"; startOffset: number; endOffset: number; locator: { lineStart?: number; lineEnd?: number; pageStart?: number; pageEnd?: number } }[] } };
export type DiscoveryEvidenceView = {evidenceType?:"CONTENT_BLOCK"|"SOURCE_METADATA";sourceId:string;blockId?:string;locator?:Record<string,unknown>;snippet?:string;field?:string;value?:string};
export type DiscoveryCandidate = { candidateId:string; confidence:number; method:string; reasons:string[]; reviewStatus:"UNREVIEWED"|"ACCEPTED"|"REJECTED"; evidence:DiscoveryEvidenceView|DiscoveryEvidenceView[]; sourceId?:string; type?:string; labelText?:string; title?:string; role?:string };
export type ProjectDiscovery = { status:"NOT_DISCOVERED"|"STALE"|"READY"|"PARTIAL"; sourceCount:number; normalizedSourceCount:number; discovery?: { discoveryVersion:"1"|"2"|"3"; status:"READY"|"PARTIAL"; sourceSnapshots:{sourceId:string;displayName:string;normalizationStatus:string;blockCount:number;characterCount:number;provenance?:Record<string,unknown>}[];reviewedWorks?:{workId:string;title:string;sourceIds:string[];divisionCandidateIds:string[];reviewStatus:string;confirmedAt:string}[];workCandidates:DiscoveryCandidate[];titleCandidates:DiscoveryCandidate[];sourceRoleCandidates:DiscoveryCandidate[];structureCandidates:DiscoveryCandidate[];ambiguities:{code:string;message:string}[] } };
export type NarrativeEntityType="CHARACTER"|"LOCATION"|"ORGANIZATION"|"CREATURE"|"OBJECT"|"FAMILY_HOUSE"|"POWER_ABILITY"|"UNKNOWN";
export type EntityCandidate={candidateId:string;nameCandidate:string;typeCandidate:NarrativeEntityType;reviewedType?:NarrativeEntityType;displayNameOverride?:string;confidence:number;methods:string[];reasons:string[];mentionIds:string[];sourceIds?:string[];aliasCandidates:{aliasCandidateId:string;alias:string;reviewStatus:"UNREVIEWED"|"ACCEPTED"|"REJECTED"}[];reviewStatus:"UNREVIEWED"|"ACCEPTED"|"REJECTED";entityId?:string};
export type EntityMention={mentionId:string;candidateId:string;sourceId:string;sourceDisplayName:string;surfaceText:string;startOffset:number;endOffset:number;excerpt:string;excerptStart:number;locator:{lineStart?:number;lineEnd?:number;pageStart?:number;pageEnd?:number};method:string;confidence:number;assignmentStatus?:"ASSIGNED_TO_ENTITY"|"NOT_ENTITY_USE"|"UNRESOLVED";assignedEntityId?:string};
export type ConfirmedNarrativeEntity={entityId:string;candidateId:string;workCandidateId:string;sourceId:string;sourceIds?:string[];workIds?:string[];displayName:string;surfaceForms?:string[];type:NarrativeEntityType;mentionIds:string[];origin:"EXTRACTED"|"USER_CREATED";createdAt:string};
export type EntityExtraction={status:"NOT_EXTRACTED"|"READY"|"PARTIAL"|"STALE"|"FAILED";sourceCount:number;normalizedSourceCount:number;reviewReconciliationRequiredCount?:number;extraction?:{candidates:EntityCandidate[];mentions:EntityMention[];ambiguities:{ambiguityId:string;code:string;message:string;candidateIds:string[];aliasCandidateIds:string[];reviewStatus:string}[];sourceSnapshots:{sourceId:string;normalizationStatus:string}[];confirmedEntities:ConfirmedNarrativeEntity[]}};
export type FactValue={type:"TEXT";value:string}|{type:"NUMBER";value:number}|{type:"BOOLEAN";value:boolean}|{type:"ENTITY_REFERENCE";entityId:string};
export type NarrativeFactCandidate={factCandidateId:string;subjectEntityId:string;predicate:string;customPredicate?:string;value:FactValue;status:string;proposalOrigin?:"DETERMINISTIC"|"AI_ASSISTED"|"BOTH";canonEligibility?:"ACTIVE_SOURCE"|"MIXED_ACTIVE_AND_DRAFT"|"DRAFT_SOURCE_ONLY";confidence:number;evidenceIds:string[];methods:string[];reviewStatus:"UNREVIEWED"|"ACCEPTED"|"REJECTED";reviewMetadata?:{actor:"USER";reviewedAt:string;action:"ACCEPT"|"CONFIRM"|"REJECT";rationale?:string};ambiguityIds:string[];conflictId?:string};
export type NarrativeFact={factId:string;sourceCandidateId?:string;subjectEntityId:string;predicate:string;customPredicate?:string;value:FactValue;status:string;confidence:number;evidenceIds:string[];methods:string[];reviewStatus:"UNREVIEWED"|"ACCEPTED"|"REJECTED";origin:string;rationale?:string};
export type NarrativeEvidence={evidenceId:string;evidenceType:"DIRECT_TEXT"|"USER_PROVIDED";sourceId?:string;sourceDisplayName?:string;sourceEditorial?:{chapterId:string;sourceStatus:string;canonStatus:string;activeCanon:boolean;recordKind:"chapter"|"publication_copy"};blockId?:string;startOffset?:number;endOffset?:number;surfaceText?:string;excerpt?:string;excerptStart?:number;quality:string;note?:string;locator?:{lineStart?:number;lineEnd?:number;pageStart?:number;pageEnd?:number}};
export type NarrativeConflict={conflictId:string;subjectEntityId:string;predicate:string;factCandidateIds:string[];status:"OPEN"|"RESOLVED"|"DISMISSED";reason:string;reviewStatus:string;resolution?:{kind:string;selectedFactCandidateId?:string;rationale?:string}};
export type NarrativeAiPreview={status:"NOT_RUN"|"RUNNING"|"PARTIAL"|"READY"|"FAILED"|"STALE";available:boolean;provider?:string;model?:string;contextUnitCount:number;sourceCount:number;draftSourceCount:number;approximateInputCharacters:number;completedContextCount:number;failedContextCount:number};
export type NarrativeCanonReview={status:"NOT_EXTRACTED"|"READY"|"PARTIAL"|"STALE";confirmedEntityCount:number;ai?:NarrativeAiPreview;extraction?:{factCandidates:NarrativeFactCandidate[];confirmedFacts:NarrativeFact[];evidence:NarrativeEvidence[];conflicts:NarrativeConflict[];ambiguities:{ambiguityId:string;reason:string;factCandidateIds:string[];reviewStatus:string}[]}};
export type BibleFactReference={factId?:string;candidateId?:string;status:string;predicate:string;customPredicate?:string;value:FactValue;evidenceIds:string[]};
export type NarrativeTimelineEntry={eventId:string;projectId:string;title:string;description?:string;eventIdentityId?:string;participantIdentityIds:string[];placeIdentityIds:string[];chronologicalOrder:number;temporalKind:"EXACT"|"APPROXIMATE"|"PERIOD"|"ERA"|"RELATIVE"|"UNKNOWN";temporalLabel?:string;periodLabel?:string;appearances:{appearanceId:string;workId?:string;order:number;positionLabel?:string}[];provenance:string[];editorialStatus:"DRAFT"|"REVIEWED"|"ACCEPTED_EDITORIALLY";revision:number;createdAt:string;updatedAt:string;history:{revision:number;changedAt:string;summary:string}[]};
export type ProjectBible={status:"NOT_GENERATED"|"READY"|"PARTIAL"|"STALE";bible:{bibleId:string;status:"READY"|"PARTIAL";works:{workId:string;title:string|null;entityIds:string[];sourceIds:string[];structureSummary:{candidateId:string;type:string;label:string;level:number}[];openConflictIds:string[]}[];entityEntries:{entityId:string;displayName:string;entityType:NarrativeEntityType;workIds:string[];confirmedAliases:string[];sourceIds:string[];mentionCount:number;confirmedFacts:BibleFactReference[];inferredFacts:BibleFactReference[];ambiguousFacts:BibleFactReference[];conflictingFacts:BibleFactReference[]}[];openConflicts:{conflictId:string;subjectEntityId:string;reason:string;predicate:string}[];issues:{issueId:string;kind:string;label:string;entityId?:string;candidateId?:string}[];statistics:Record<string,number>}|null;notes:{schemaVersion:"1";notes:{noteId:string;scope:"PROJECT"|"WORK"|"ENTITY";workId?:string;entityId?:string;text:string;createdAt:string;updatedAt:string;editorialSection?:{title:string;order:number;revision:number;provenance:string[]}}[]}};
export type StrategyDraftInput={targetFormat:{type:"VERTICAL_SHORT_DRAMA";aspectRatio:"9:16"};durationPolicy:{minSeconds:number;targetSeconds:number;maxSeconds:number};episodeCountPolicy:{type:"AUTO"}|{type:"EXACT";count:number}|{type:"RANGE";min:number;max:number};sourceScope:{type:"FULL_WORK"}|{type:"SELECTED_DIVISIONS";divisionIds:string[]};fidelityPolicy:"STRICT"|"BALANCED"|"FREE";canonPolicy:"PRESERVE_CONFIRMED"|"ALLOW_EXPLICIT_DEVIATIONS";pacingPolicy:"SLOW"|"BALANCED"|"FAST";openingHookPolicy:"REQUIRED"|"PREFERRED"|"NONE";hookWindowSeconds?:number;endingPolicy:"CLIFFHANGER_REQUIRED"|"CLIFFHANGER_PREFERRED"|"NATURAL_BEAT";narrationPolicy:"AVOID"|"ALLOW"|"PREFER";dialoguePolicy:"CONCISE"|"BALANCED"|"DIALOGUE_DRIVEN";adaptationPriorities:string[];productionConstraints:{preferExistingAssets:boolean;maxDistinctLocationsPerEpisode?:number;maxSpeakingCharactersPerEpisode?:number;productionNotes?:string};targetLanguage?:string;targetPlatform?:string;audienceNotes?:string;contentGuidance?:string;adaptationNotes?:string;protectedEntityIds:string[];protectedFactIds:string[];transformationPermissions:{allowEventReordering:boolean;allowCharacterMerging:boolean;allowLocationMerging:boolean;allowNarrationCompression:boolean}};
export type AdaptationStrategyView={status:"NOT_AVAILABLE"|"NOT_CREATED"|"READY";strategy:({strategyId:string;projectId:string;workId:string;editorialWorkId?:string;approvalStatus:"DRAFT"|"APPROVED";upstreamStatus:"CURRENT"|"STALE";inputSnapshot:unknown;approvalHistory:{approvedAt:string}[];createdAt:string;updatedAt:string;approvedAt?:string}&StrategyDraftInput)|null;effectiveReady:boolean;missingDivisionIds:string[];missingEntityIds:string[];missingFactIds:string[];warnings:string[];availableWorks:{workId:string;title:string|null}[];availableDivisions:{divisionId:string;label:string;type:string;sourceId:string}[];availableEntities:{entityId:string;displayName:string;type:string}[];availableFacts:{factId:string;entityId:string;label:string}[]};

type Envelope<T> = { data: T };
export class ApiError extends Error {
  constructor(message: string, readonly code: string, readonly status: number, readonly details?: unknown) { super(message); }
}

export class VertoriaApi {
  private token: string | undefined;
  private project: ProjectSession | undefined;

  async initialize(): Promise<void> {
    this.project = undefined;
    const meta = document.querySelector<HTMLMetaElement>('meta[name="vertoria-token"]');
    const injected = meta?.content;
    if (meta) meta.remove();
    if (injected && injected !== "__VERTORIA_RUNTIME_TOKEN__") this.token = injected;
    else this.token = (await this.request<{ token: string }>("/api/v1/bootstrap", { bootstrap: true })).token;
    // Startup always lands on the launcher; release an old runtime session without reopening it.
    const saved = sessionStorage.getItem("vertoria-session-id");
    sessionStorage.removeItem("vertoria-session-id");
    if (saved) await this.request(`/api/v1/projects/${encodeURIComponent(saved)}`, { method: "DELETE" }).catch(() => undefined);
  }

  /** Initializes credentials and restores only an already-open session for the isolated read-only design lab. */
  async initializeExistingSessionReadOnly(): Promise<ProjectSession | undefined> {
    this.project = undefined;
    const meta = document.querySelector<HTMLMetaElement>('meta[name="vertoria-token"]');
    const injected = meta?.content;
    if (meta) meta.remove();
    if (injected && injected !== "__VERTORIA_RUNTIME_TOKEN__") this.token = injected;
    else this.token = (await this.request<{ token: string }>("/api/v1/bootstrap", { bootstrap: true })).token;
    const saved = sessionStorage.getItem("vertoria-session-id");
    if (!saved) return undefined;
    try {
      const summary = await this.get<Summary>(`/api/v1/projects/${encodeURIComponent(saved)}`);
      this.project = { id: saved, stableProjectId: summary.project_identity, mode: summary.access_mode, metadata: { name: summary.metadata.name, format: summary.metadata.format } };
      return this.project;
    } catch (error) {
      throw error;
    }
  }

  get currentProject(): ProjectSession | undefined { return this.project; }
  async openProject(projectRoot: string, mode: Mode): Promise<ProjectSession> {
    const result = await this.request<{ session_id: string; project_identity: string; access_mode: Mode; project: { name: string; format: string } }>("/api/v1/projects/open", { method: "POST", body: { projectRoot, mode } });
    this.project = { id: result.session_id, stableProjectId: result.project_identity, mode: result.access_mode, metadata: result.project };
    sessionStorage.setItem("vertoria-session-id", result.session_id);
    return this.project;
  }
  async inspectProject(projectRoot: string): Promise<InspectedProject> { const result = await this.request<{ project_kind: ProjectKind; project: InspectedProject["project"] }>("/api/v1/projects/inspect", { method: "POST", body: { projectRoot } }); return { projectKind: result.project_kind, project: result.project }; }
  async createLegacyWorkingCopy(sourceRoot: string, destinationParent: string, folderName: string): Promise<ProjectSession> {
    const result = await this.request<{ session_id: string; project_identity: string; access_mode: Mode; project: { name: string; format: string } }>("/api/v1/projects/legacy-copy", { method: "POST", body: { sourceRoot, destinationParent, folderName } });
    this.project = { id: result.session_id, stableProjectId: result.project_identity, mode: result.access_mode, metadata: result.project };
    sessionStorage.setItem("vertoria-session-id", result.session_id);
    return this.project;
  }
  async createProject(displayName: string, parentDirectory: string, folderName: string): Promise<ProjectSession> {
    const result = await this.request<{ session_id: string; project_identity: string; access_mode: Mode; project: { name: string; format: string } }>("/api/v1/projects", { method: "POST", body: { displayName, parentDirectory, folderName } });
    this.project = { id: result.session_id, stableProjectId: result.project_identity, mode: result.access_mode, metadata: result.project };
    sessionStorage.setItem("vertoria-session-id", result.session_id);
    return this.project;
  }
  listRecentProjects(): Promise<RecentProject[]> { return this.get("/api/v1/recent-projects"); }
  lastProject(): Promise<RecentProject | null> { return this.get("/api/v1/last-project"); }
  async openRecentProject(projectId: string): Promise<ProjectSession> {
    const result = await this.request<{ session_id: string; project_identity: string; access_mode: Mode; project: { name: string; format: string } }>(`/api/v1/recent-projects/${encodeURIComponent(projectId)}/open`, { method: "POST", body: {} });
    this.project = { id: result.session_id, stableProjectId: result.project_identity, mode: result.access_mode, metadata: result.project };
    sessionStorage.setItem("vertoria-session-id", result.session_id);
    return this.project;
  }
  removeRecentProject(projectId: string): Promise<{ removed: boolean }> { return this.request(`/api/v1/recent-projects/${encodeURIComponent(projectId)}`, { method: "DELETE" }); }
  async closeProject(): Promise<void> {
    if (this.project) await this.request(`/api/v1/projects/${encodeURIComponent(this.project.id)}`, { method: "DELETE" });
    this.project = undefined;
    sessionStorage.removeItem("vertoria-session-id");
  }
  get<T>(path: string): Promise<T> { return this.request<T>(path); }
  post<T>(path: string, body: unknown): Promise<T> { return this.request<T>(path, { method: "POST", body }); }
  patch<T>(path: string, body: unknown): Promise<T> { return this.request<T>(path, { method: "PATCH", body }); }
  async pickProjectDirectory(): Promise<string | null> {
    return (await this.request<{ projectRoot: string | null }>("/api/v1/project-directory/pick", { method: "POST", body: {} })).projectRoot;
  }
  async pickSourceFile(): Promise<string | null> {
    return (await this.request<{ sourcePath: string | null }>("/api/v1/source-file/pick", { method: "POST", body: {} })).sourcePath;
  }
  listSources(sessionId: string): Promise<SourceDocument[]> { return this.get(`/api/v1/projects/${encodeURIComponent(sessionId)}/sources`); }
  previewSourceAdoption(sessionId: string): Promise<SourceAdoptionPreview> { return this.get(`/api/v1/projects/${encodeURIComponent(sessionId)}/sources/adoption`); }
  adoptExistingSources(sessionId: string): Promise<SourceAdoptionResult> { return this.post(`/api/v1/projects/${encodeURIComponent(sessionId)}/sources/adoption`, {}); }
  importSource(sessionId: string, sourcePath: string): Promise<{ status: "IMPORTED" | "ALREADY_IMPORTED"; source: SourceDocument }> {
    return this.post(`/api/v1/projects/${encodeURIComponent(sessionId)}/sources`, { sourcePath });
  }
  sourcePreview(sessionId: string, sourceId: string): Promise<SourcePreview> {
    return this.get(`/api/v1/projects/${encodeURIComponent(sessionId)}/sources/${encodeURIComponent(sourceId)}/preview`);
  }
  normalizedSource(sessionId: string, sourceId: string): Promise<NormalizedSourceView> { return this.get(`/api/v1/projects/${encodeURIComponent(sessionId)}/sources/${encodeURIComponent(sourceId)}/normalized`); }
  normalizeSource(sessionId: string, sourceId: string): Promise<NormalizedSourceView> { return this.post(`/api/v1/projects/${encodeURIComponent(sessionId)}/sources/${encodeURIComponent(sourceId)}/normalized`, {}); }
  projectDiscovery(sessionId:string):Promise<ProjectDiscovery>{return this.get(`/api/v1/projects/${encodeURIComponent(sessionId)}/discovery`);}
  runProjectDiscovery(sessionId:string):Promise<unknown>{return this.post(`/api/v1/projects/${encodeURIComponent(sessionId)}/discovery`,{});}
  reviewDiscoveryCandidate(sessionId:string,candidateId:string,decision:"ACCEPTED"|"REJECTED"):Promise<unknown>{return this.post(`/api/v1/projects/${encodeURIComponent(sessionId)}/discovery/candidates/${encodeURIComponent(candidateId)}/review`,{decision});}
  confirmDiscoveryWork(sessionId:string,input:{title:string;sourceIds:string[];divisionCandidateIds:string[]}):Promise<unknown>{return this.post(`/api/v1/projects/${encodeURIComponent(sessionId)}/discovery/works`,input);}
  entityExtraction(sessionId:string):Promise<EntityExtraction>{return this.get(`/api/v1/projects/${encodeURIComponent(sessionId)}/entity-extraction`);}
  runEntityExtraction(sessionId:string):Promise<EntityExtraction>{return this.post(`/api/v1/projects/${encodeURIComponent(sessionId)}/entity-extraction`,{});}
  reviewEntityCandidate(sessionId:string,candidateId:string,decision:"ACCEPTED"|"REJECTED",patch?:{type?:NarrativeEntityType;displayName?:string}):Promise<EntityExtraction>{return this.post(`/api/v1/projects/${encodeURIComponent(sessionId)}/entity-extraction/candidates/${encodeURIComponent(candidateId)}/review`,{decision,...patch});}
  correctEntityCandidate(sessionId:string,candidateId:string,patch:{type?:NarrativeEntityType;displayName?:string}):Promise<EntityExtraction>{return this.patch(`/api/v1/projects/${encodeURIComponent(sessionId)}/entity-extraction/candidates/${encodeURIComponent(candidateId)}`,patch);}
  resolveSameEntity(sessionId:string,candidateId:string,input:{targetEntityId:string;displayName?:string}):Promise<EntityExtraction>{return this.post(`/api/v1/projects/${encodeURIComponent(sessionId)}/entity-extraction/candidates/${encodeURIComponent(candidateId)}/same-entity`,input);}
  setEntityMentionDisposition(sessionId:string,candidateId:string,mentionId:string,disposition:"ASSIGNED_TO_ENTITY"|"NOT_ENTITY_USE"|"UNRESOLVED"):Promise<EntityExtraction>{return this.post(`/api/v1/projects/${encodeURIComponent(sessionId)}/entity-extraction/candidates/${encodeURIComponent(candidateId)}/mentions/${encodeURIComponent(mentionId)}`,{disposition});}
  updateConfirmedEntity(sessionId:string,entityId:string,input:{displayName?:string;type?:NarrativeEntityType;surfaceForms?:string[]}):Promise<EntityExtraction>{return this.patch(`/api/v1/projects/${encodeURIComponent(sessionId)}/entity-extraction/entities/${encodeURIComponent(entityId)}`,input);}
  listNarrativeIdentities(sessionId:string,query=""):Promise<NarrativeIdentityView[]>{const suffix=query?`?q=${encodeURIComponent(query)}`:"";return this.get(`/api/v1/projects/${encodeURIComponent(sessionId)}/narrative-identities${suffix}`);}
  createNarrativeIdentity(sessionId:string,input:{idempotencyKey:string;type:string;customTypeLabel?:string;primaryName:string;aliases:string[];description?:string;workIds:string[];provenance:string[];evidenceRefs:string[]}):Promise<NarrativeIdentityView>{return this.post(`/api/v1/projects/${encodeURIComponent(sessionId)}/narrative-identities`,input);}
  updateNarrativeIdentity(sessionId:string,identityId:string,expectedRevision:string,patch:Partial<Pick<NarrativeIdentity,"type"|"customTypeLabel"|"primaryName"|"aliases"|"description"|"workIds"|"provenance"|"evidenceRefs">>):Promise<NarrativeIdentityView>{return this.patch(`/api/v1/projects/${encodeURIComponent(sessionId)}/narrative-identities/${encodeURIComponent(identityId)}`,{expectedRevision,patch});}
  listNarrativeRelationshipTypes(sessionId:string):Promise<RelationshipTypeDefinition[]>{return this.get(`/api/v1/projects/${encodeURIComponent(sessionId)}/narrative-relationship-types`);}
  createNarrativeRelationshipType(sessionId:string,input:{name:string;description?:string;category:string;compatibleIdentityTypes:string[];directionality:"DIRECTED"|"SYMMETRIC";genealogySemantics?:GenealogySemantics;inverseTypeId?:string;aliases:string[]}):Promise<RelationshipTypeDefinition>{return this.post(`/api/v1/projects/${encodeURIComponent(sessionId)}/narrative-relationship-types`,input);}
  updateNarrativeRelationshipType(sessionId:string,typeId:string,expectedRevision:number,patch:Partial<Pick<RelationshipTypeDefinition,"name"|"description"|"category"|"compatibleIdentityTypes"|"directionality"|"genealogySemantics"|"inverseTypeId"|"aliases">>):Promise<RelationshipTypeDefinition>{return this.patch(`/api/v1/projects/${encodeURIComponent(sessionId)}/narrative-relationship-types/${encodeURIComponent(typeId)}`,{expectedRevision,patch});}
  archiveNarrativeRelationshipType(sessionId:string,typeId:string,expectedRevision:number):Promise<RelationshipTypeDefinition>{return this.post(`/api/v1/projects/${encodeURIComponent(sessionId)}/narrative-relationship-types/${encodeURIComponent(typeId)}/archive`,{expectedRevision});}
  listNarrativeRelationships(sessionId:string,identityId:string):Promise<NarrativeRelationshipSummary[]>{return this.get(`/api/v1/projects/${encodeURIComponent(sessionId)}/narrative-identities/${encodeURIComponent(identityId)}/relationships`);}
  getNarrativeRelationship(sessionId:string,relationshipId:string):Promise<NarrativeRelationship>{return this.get(`/api/v1/projects/${encodeURIComponent(sessionId)}/narrative-relationships/${encodeURIComponent(relationshipId)}`);}
  createNarrativeRelationship(sessionId:string,input:{relationshipTypeId:string;participants:{identityId:string;role:string}[];direction:"DIRECTED"|"SYMMETRIC";workIds:string[];description?:string;period?:{label?:string;start?:string;end?:string};evidenceRefs:string[];provenance:string[]}):Promise<NarrativeRelationship>{return this.post(`/api/v1/projects/${encodeURIComponent(sessionId)}/narrative-relationships`,input);}
  updateNarrativeRelationship(sessionId:string,relationshipId:string,expectedRevision:number,patch:Partial<Pick<NarrativeRelationship,"relationshipTypeId"|"participants"|"direction"|"workIds"|"description"|"period"|"evidenceRefs"|"provenance">>):Promise<NarrativeRelationship>{return this.patch(`/api/v1/projects/${encodeURIComponent(sessionId)}/narrative-relationships/${encodeURIComponent(relationshipId)}`,{expectedRevision,patch});}
  narrativeFacts(sessionId:string):Promise<NarrativeCanonReview>{return this.get(`/api/v1/projects/${encodeURIComponent(sessionId)}/narrative-facts`);}
  narrativeAiPreview(sessionId:string):Promise<NarrativeAiPreview>{return this.get(`/api/v1/projects/${encodeURIComponent(sessionId)}/narrative-facts/ai`);}
  proposeNarrativeFactsWithAi(sessionId:string):Promise<NarrativeCanonReview>{return this.post(`/api/v1/projects/${encodeURIComponent(sessionId)}/narrative-facts/ai`,{confirmed:true});}
  extractNarrativeFacts(sessionId:string):Promise<NarrativeCanonReview>{return this.post(`/api/v1/projects/${encodeURIComponent(sessionId)}/narrative-facts`,{});}
  reviewNarrativeFact(sessionId:string,candidateId:string,action:"ACCEPT"|"CONFIRM"|"REJECT"):Promise<NarrativeCanonReview>{return this.post(`/api/v1/projects/${encodeURIComponent(sessionId)}/narrative-facts/candidates/${encodeURIComponent(candidateId)}/review`,{action});}
  createManualNarrativeFact(sessionId:string,input:unknown):Promise<NarrativeCanonReview>{return this.post(`/api/v1/projects/${encodeURIComponent(sessionId)}/narrative-facts/confirmed`,input);}
  resolveNarrativeConflict(sessionId:string,conflictId:string,input:unknown):Promise<NarrativeCanonReview>{return this.post(`/api/v1/projects/${encodeURIComponent(sessionId)}/narrative-facts/conflicts/${encodeURIComponent(conflictId)}/resolve`,input);}
  projectBible(sessionId:string):Promise<ProjectBible>{return this.get(`/api/v1/projects/${encodeURIComponent(sessionId)}/bible`);}
  buildProjectBible(sessionId:string):Promise<unknown>{return this.post(`/api/v1/projects/${encodeURIComponent(sessionId)}/bible/build`,{});}
  createBibleNote(sessionId:string,input:{scope:"PROJECT"|"WORK"|"ENTITY";workId?:string;entityId?:string;text:string;sectionTitle?:string;sectionOrder?:number}):Promise<ProjectBible["notes"]["notes"][number]>{return this.post(`/api/v1/projects/${encodeURIComponent(sessionId)}/bible/notes`,input);}
  updateBibleNote(sessionId:string,noteId:string,text:string,expectedRevision?:number):Promise<ProjectBible["notes"]["notes"][number]>{return this.request(`/api/v1/projects/${encodeURIComponent(sessionId)}/bible/notes/${encodeURIComponent(noteId)}`,{method:"PATCH",body:{text,...(expectedRevision===undefined?{}:{expectedRevision})}});}
  updateBibleEditorialSection(sessionId:string,noteId:string,input:{expectedRevision:number;title?:string;text?:string;order?:number}):Promise<ProjectBible["notes"]["notes"][number]>{return this.request(`/api/v1/projects/${encodeURIComponent(sessionId)}/bible/notes/${encodeURIComponent(noteId)}`,{method:"PATCH",body:input});}
  listNarrativeTimeline(sessionId:string):Promise<NarrativeTimelineEntry[]>{return this.get(`/api/v1/projects/${encodeURIComponent(sessionId)}/narrative-timeline`);}
  createNarrativeTimelineEntry(sessionId:string,input:Omit<NarrativeTimelineEntry,"eventId"|"projectId"|"revision"|"createdAt"|"updatedAt"|"history">):Promise<NarrativeTimelineEntry>{return this.post(`/api/v1/projects/${encodeURIComponent(sessionId)}/narrative-timeline`,input);}
  updateNarrativeTimelineEntry(sessionId:string,eventId:string,expectedRevision:number,patch:Partial<Omit<NarrativeTimelineEntry,"eventId"|"projectId"|"revision"|"createdAt"|"updatedAt"|"history">>):Promise<NarrativeTimelineEntry>{return this.patch(`/api/v1/projects/${encodeURIComponent(sessionId)}/narrative-timeline/${encodeURIComponent(eventId)}`,{expectedRevision,patch});}
  reorderBibleEditorialSections(sessionId:string,input:{entityId:string;orderedNoteIds:string[];expectedRevisions:Record<string,number>}):Promise<ProjectBible["notes"]["notes"][number][]>{return this.post(`/api/v1/projects/${encodeURIComponent(sessionId)}/bible/notes/reorder`,input);}
  deleteBibleNote(sessionId:string,noteId:string):Promise<unknown>{return this.request(`/api/v1/projects/${encodeURIComponent(sessionId)}/bible/notes/${encodeURIComponent(noteId)}`,{method:"DELETE"});}
  adaptationStrategy(sessionId:string,workId:string):Promise<AdaptationStrategyView>{return this.get(`/api/v1/projects/${encodeURIComponent(sessionId)}/adaptation/strategy?workId=${encodeURIComponent(workId)}`);}
  createAdaptationStrategy(sessionId:string,workId:string):Promise<AdaptationStrategyView>{return this.post(`/api/v1/projects/${encodeURIComponent(sessionId)}/adaptation/strategy`,{workId});}
  updateAdaptationStrategy(sessionId:string,workId:string,input:StrategyDraftInput):Promise<AdaptationStrategyView>{return this.request(`/api/v1/projects/${encodeURIComponent(sessionId)}/adaptation/strategy/${encodeURIComponent(workId)}`,{method:"PATCH",body:input});}
  setAdaptationEditorialSource(sessionId:string,workId:string,editorialWorkId:string|null):Promise<AdaptationStrategyView>{return this.request(`/api/v1/projects/${encodeURIComponent(sessionId)}/adaptation/strategy/${encodeURIComponent(workId)}/editorial-source`,{method:"PUT",body:{editorialWorkId}});}
  approveAdaptationStrategy(sessionId:string,workId:string):Promise<AdaptationStrategyView>{return this.post(`/api/v1/projects/${encodeURIComponent(sessionId)}/adaptation/strategy/${encodeURIComponent(workId)}/approve`,{});}
  applyAdaptationPreset(sessionId:string,workId:string,fidelity:"STRICT"|"BALANCED"|"FREE"):Promise<AdaptationStrategyView>{return this.post(`/api/v1/projects/${encodeURIComponent(sessionId)}/adaptation/strategy/${encodeURIComponent(workId)}/preset`,{fidelity});}
  listProductionEpisodes(sessionId:string):Promise<Episode[]>{return this.get(`/api/v1/projects/${encodeURIComponent(sessionId)}/episodes`);}
  createProductionEpisode(sessionId:string,input:{code:string;title:string;description:string;adaptationBreakdown:NonNullable<Episode["adaptationBreakdown"]>}):Promise<Episode>{return this.post(`/api/v1/projects/${encodeURIComponent(sessionId)}/episodes`,input);}
  updateProductionEpisode(sessionId:string,episode:Episode,patch:Partial<Pick<Episode,"title"|"description"|"adaptationBreakdown">>):Promise<Episode>{return this.request(`/api/v1/projects/${encodeURIComponent(sessionId)}/episodes/${encodeURIComponent(episode.id)}`,{method:"PATCH",body:{expectedVersion:episode.version,patch}});}
  listProductionScenes(sessionId:string,episodeId:string):Promise<Scene[]>{return this.get(`/api/v1/projects/${encodeURIComponent(sessionId)}/episodes/${encodeURIComponent(episodeId)}/scenes`);}
  createProductionScene(sessionId:string,episodeId:string,input:{code:string;title:string;description:string;order:number;dramaticPurpose:string;narrativeOriginNodeId:string|null}):Promise<Scene>{return this.post(`/api/v1/projects/${encodeURIComponent(sessionId)}/episodes/${encodeURIComponent(episodeId)}/scenes`,input);}
  updateProductionScene(sessionId:string,scene:Scene,patch:Partial<Pick<Scene,"title"|"description"|"order"|"dramaticPurpose"|"narrativeOriginNodeId"|"screenplay">>):Promise<Scene>{return this.request(`/api/v1/projects/${encodeURIComponent(sessionId)}/scenes/${encodeURIComponent(scene.id)}`,{method:"PATCH",body:{expectedVersion:scene.version,patch}});}
  getAssetPreviewBlob(sessionId: string, assetId: string): Promise<Blob> {
    return this.getMediaBlob(`/api/v1/projects/${encodeURIComponent(sessionId)}/assets/${encodeURIComponent(assetId)}/preview`, "image/");
  }
  listRecoveredVisuals(sessionId: string): Promise<RecoveredVisual[]> { return this.get(`/api/v1/projects/${encodeURIComponent(sessionId)}/recovered-visuals`); }
  getRecoveredVisualPreviewBlob(sessionId: string, assetId: string): Promise<Blob> { return this.getMediaBlob(`/api/v1/projects/${encodeURIComponent(sessionId)}/recovered-visuals/${encodeURIComponent(assetId)}/preview`, "image/"); }
  getVoiceAudioBlob(sessionId: string, voiceId: string): Promise<Blob> {
    return this.getMediaBlob(`/api/v1/projects/${encodeURIComponent(sessionId)}/voices/${encodeURIComponent(voiceId)}/audio`, "audio/");
  }
  listWritingDocuments(sessionId: string): Promise<WritingDocument[]> { return this.get(`/api/v1/projects/${encodeURIComponent(sessionId)}/writing/documents`); }
  getWritingCollection(sessionId: string): Promise<WritingCollection> { return this.get(`/api/v1/projects/${encodeURIComponent(sessionId)}/writing/collection`); }
  linkExistingSourceWork(sessionId: string, sourceWorkId: string, targetEditorialWorkId?: string): Promise<WritingCollection> { return this.post(`/api/v1/projects/${encodeURIComponent(sessionId)}/writing/collection/link-source-work`, { sourceWorkId, ...(targetEditorialWorkId ? { targetEditorialWorkId } : {}) }); }
  updateWritingCollection(sessionId: string, expectedRevision: number, collection: Pick<WritingCollection, "works" | "nodes" | "documentStatuses">): Promise<WritingCollection> {
    return this.request(`/api/v1/projects/${encodeURIComponent(sessionId)}/writing/collection`, { method: "PUT", body: { expectedRevision, collection } });
  }
  async openWritingDocument(sessionId: string, documentId: string): Promise<{ bytes: ArrayBuffer; etag: string }> {
    const response = await this.fetchAuthenticated(`/api/v1/projects/${encodeURIComponent(sessionId)}/writing/documents/${encodeURIComponent(documentId)}`);
    if (!response.ok || !response.headers.get("content-type")?.toLowerCase().startsWith("application/vnd.openxmlformats-officedocument.wordprocessingml.document")) {
      await this.throwMediaError(response);
    }
    return { bytes: await response.arrayBuffer(), etag: (response.headers.get("etag") ?? "").replace(/^\"|\"$/g, "") };
  }
  listWritingDocumentVersions(sessionId: string, documentId: string): Promise<WritingDocumentVersionList> {
    return this.get(`/api/v1/projects/${encodeURIComponent(sessionId)}/writing/documents/${encodeURIComponent(documentId)}/versions`);
  }
  async openWritingDocumentVersion(sessionId: string, documentId: string, revision: number): Promise<{ bytes: ArrayBuffer; etag: string }> {
    const response = await this.fetchAuthenticated(`/api/v1/projects/${encodeURIComponent(sessionId)}/writing/documents/${encodeURIComponent(documentId)}/versions/${revision}`);
    if (!response.ok || !response.headers.get("content-type")?.toLowerCase().startsWith("application/vnd.openxmlformats-officedocument.wordprocessingml.document")) await this.throwMediaError(response);
    return { bytes: await response.arrayBuffer(), etag: (response.headers.get("etag") ?? "").replace(/^\"|\"$/g, "") };
  }
  acquireWritingLease(sessionId: string, documentId: string, clientId: string): Promise<WritingLease> {
    return this.request(`/api/v1/projects/${encodeURIComponent(sessionId)}/writing/documents/${encodeURIComponent(documentId)}/lease`, { method: "POST", body: { clientId } });
  }
  renewWritingLease(sessionId: string, documentId: string, clientId: string, leaseToken: string): Promise<WritingLease> {
    return this.request(`/api/v1/projects/${encodeURIComponent(sessionId)}/writing/documents/${encodeURIComponent(documentId)}/lease`, { method: "PUT", headers: { "X-Writing-Client": clientId, "X-Writing-Lease": leaseToken } });
  }
  releaseWritingLease(sessionId: string, documentId: string, clientId: string, leaseToken: string): Promise<{ released: boolean }> {
    return this.request(`/api/v1/projects/${encodeURIComponent(sessionId)}/writing/documents/${encodeURIComponent(documentId)}/lease`, { method: "DELETE", headers: { "X-Writing-Client": clientId, "X-Writing-Lease": leaseToken } });
  }
  createWritingHandoff(sessionId: string, documentId: string, clientId: string, leaseToken: string, expectedEtag: string, recipientClientId: string): Promise<{ ticket: string; expiresAt: number }> {
    return this.request(`/api/v1/projects/${encodeURIComponent(sessionId)}/writing/documents/${encodeURIComponent(documentId)}/handoff`, { method: "POST", headers: { "X-Writing-Client": clientId, "X-Writing-Lease": leaseToken }, body: { expectedEtag, recipientClientId, flushConfirmed: true } });
  }
  consumeWritingHandoff(sessionId: string, ticket: string, recipientClientId: string, documentId: string): Promise<WritingLease> {
    return this.request(`/api/v1/projects/${encodeURIComponent(sessionId)}/writing/handoff/consume`, { method: "POST", body: { ticket, recipientClientId, documentId } });
  }
  restoreWritingDocumentVersion(sessionId: string, documentId: string, revision: number, expectedEtag: string, clientId: string, leaseToken: string): Promise<WritingDocument> {
    return this.request(`/api/v1/projects/${encodeURIComponent(sessionId)}/writing/documents/${encodeURIComponent(documentId)}/versions/${revision}/restore`, { method: "POST", headers: { "If-Match": `\"${expectedEtag}\"`, "X-Writing-Client": clientId, "X-Writing-Lease": leaseToken } });
  }
  async createWritingDocument(sessionId: string, name: string, bytes: ArrayBuffer): Promise<WritingDocument> {
    return this.writeWritingDocx(`/api/v1/projects/${encodeURIComponent(sessionId)}/writing/documents?name=${encodeURIComponent(name)}`, "POST", bytes);
  }
  async saveWritingDocument(sessionId: string, documentId: string, bytes: ArrayBuffer, etag: string, clientId: string, leaseToken: string): Promise<WritingDocument> {
    return this.writeWritingDocx(`/api/v1/projects/${encodeURIComponent(sessionId)}/writing/documents/${encodeURIComponent(documentId)}`, "PUT", bytes, etag, { "X-Writing-Client": clientId, "X-Writing-Lease": leaseToken });
  }
  renameWritingDocument(sessionId: string, documentId: string, name: string, etag: string, clientId: string, leaseToken: string): Promise<WritingDocument> {
    return this.request(`/api/v1/projects/${encodeURIComponent(sessionId)}/writing/documents/${encodeURIComponent(documentId)}`, { method: "PATCH", headers: { "If-Match": `\"${etag}\"`, "X-Writing-Client": clientId, "X-Writing-Lease": leaseToken }, body: { name } });
  }
  private async writeWritingDocx(path: string, method: "POST" | "PUT", bytes: ArrayBuffer, etag?: string, extraHeaders: Record<string, string> = {}): Promise<WritingDocument> {
    const headers: Record<string, string> = { "Content-Type": "application/vnd.openxmlformats-officedocument.wordprocessingml.document" };
    if (this.token) headers["X-Vertoria-Token"] = this.token;
    if (etag) headers["If-Match"] = `\"${etag}\"`;
    Object.assign(headers, extraHeaders);
    const response = await fetch(path, { method, headers, body: bytes });
    const payload = await response.json() as Envelope<WritingDocument> | { error: { code: string; message: string; details?: unknown } };
    if (!response.ok || !("data" in payload)) {
      const error = "error" in payload ? payload.error : { code: "INVALID_RESPONSE", message: "Respuesta inesperada del servidor." };
      throw new ApiError(error.message, error.code, response.status, error.details);
    }
    return payload.data;
  }
  private async fetchAuthenticated(path: string): Promise<Response> {
    const headers: Record<string, string> = {};
    if (this.token) headers["X-Vertoria-Token"] = this.token;
    try { return await fetch(path, { headers, cache: "no-store" }); }
    catch { throw new ApiError("No fue posible conectar con el servidor local.", "SERVER_UNAVAILABLE", 0); }
  }
  private async throwMediaError(response: Response): Promise<never> {
    let error = { code: "INVALID_MEDIA_RESPONSE", message: "El servidor devolvió un tipo de medio inesperado." };
    try { const payload = await response.json() as { error?: typeof error }; if (payload.error) error = payload.error; } catch { /* binary response has no JSON error body */ }
    throw new ApiError(error.message, error.code, response.status);
  }
  listManualVideoShots(sessionId:string):Promise<ManualVideoShot[]>{return this.get(`/api/v1/projects/${encodeURIComponent(sessionId)}/video-generation/shots`);}
  listVideoJobs(sessionId:string):Promise<VideoGenerationJob[]>{return this.get(`/api/v1/projects/${encodeURIComponent(sessionId)}/video-generation/jobs`);}
  createManualVideoShot(sessionId:string,input:{prompt:string;referenceAssetId:string;durationSeconds:number|null;aspectRatio:"9:16"|"16:9";name?:string;referenceAssetIds?:string[];referenceFiles?:ReferenceFileChoice[];modelId?:string;quality?:string;generateAudio?:boolean;adaptationLink?:{workId:string;strategyId:string;narrativeOriginNodeId?:string}}):Promise<ManualVideoShot>{return this.post(`/api/v1/projects/${encodeURIComponent(sessionId)}/video-generation/shots`,input);}
  simulateVideoShot(sessionId:string,shotId:string):Promise<VideoGenerationJob>{return this.post(`/api/v1/projects/${encodeURIComponent(sessionId)}/video-generation/shots/${encodeURIComponent(shotId)}/simulate`,{});}
  getVideoJob(sessionId:string,jobId:string):Promise<VideoGenerationJob>{return this.get(`/api/v1/projects/${encodeURIComponent(sessionId)}/video-generation/jobs/${encodeURIComponent(jobId)}`);}
  getVideoResultBlob(sessionId:string,jobId:string):Promise<Blob>{return this.getMediaBlob(`/api/v1/projects/${encodeURIComponent(sessionId)}/video-generation/jobs/${encodeURIComponent(jobId)}/result`,"video/");}
  listVideoReferenceVoices(sessionId:string):Promise<Voice[]>{return this.get(`/api/v1/projects/${encodeURIComponent(sessionId)}/voices`);}
  listEvoLinkVideoModels(sessionId:string):Promise<EvoLinkVideoModel[]>{return this.get(`/api/v1/projects/${encodeURIComponent(sessionId)}/video-generation/models`);}
  evoLinkVideoRuntime(sessionId:string):Promise<{provider:"evolink";runtimeCredentialAvailable:boolean}>{return this.get(`/api/v1/projects/${encodeURIComponent(sessionId)}/video-generation/runtime`);}
  estimateVideoShot(sessionId:string,input:{shotId:string;modelId:string;parameters:EvoLinkVideoParameters;referenceAssetIds:string[];referenceFiles?:ReferenceFileChoice[]}):Promise<{shot:ManualVideoShot;estimate:EvoLinkVideoEstimate;referenceKinds:string[]}>{return this.post(`/api/v1/projects/${encodeURIComponent(sessionId)}/video-generation/estimate`,input);}
  preflightVideoEstimate(sessionId:string,input:{prompt:string;modelId:string;parameters:EvoLinkVideoParameters;referenceAssetIds:string[];referenceFiles?:ReferenceFileChoice[]}):Promise<{estimate:EvoLinkPreflightEstimate;referenceKinds:string[]}>{return this.post(`/api/v1/projects/${encodeURIComponent(sessionId)}/video-generation/preflight-estimate`,input);}
  submitEvoLinkVideo(sessionId:string,input:{shotId:string;modelId:string;parameters:EvoLinkVideoParameters;referenceAssetIds:string[];referenceFiles?:ReferenceFileChoice[];estimateId:string;confirmCost:true}):Promise<VideoGenerationJob>{return this.post(`/api/v1/projects/${encodeURIComponent(sessionId)}/video-generation/generate`,input);}
  retryImportVideoJob(sessionId:string,jobId:string,manualBase64?:string):Promise<VideoGenerationJob>{return this.post(`/api/v1/projects/${encodeURIComponent(sessionId)}/video-generation/jobs/${encodeURIComponent(jobId)}/retry-import`,{manualBase64});}

  private async getMediaBlob(path: string, expectedType: "image/" | "audio/" | "video/"): Promise<Blob> {
    let response: Response;
    try { response = await fetch(path, { headers: this.token ? { "X-Vertoria-Token": this.token } : {} }); }
    catch { throw new ApiError("No fue posible conectar con el servidor local.", "SERVER_UNAVAILABLE", 0); }
    if (!response.ok) {
      const payload = await response.json() as { error?: { code: string; message: string } };
      throw new ApiError(payload.error?.message ?? "No fue posible cargar el medio.", payload.error?.code ?? "INVALID_RESPONSE", response.status);
    }
    const blob = await response.blob();
    if (!blob.type.toLowerCase().startsWith(expectedType)) {
      throw new ApiError("El servidor devolvió un tipo de medio inesperado.", "INVALID_MEDIA_RESPONSE", response.status);
    }
    return blob;
  }

  private async request<T>(path: string, options: { method?: string; body?: unknown; bootstrap?: boolean; headers?: Record<string, string> } = {}): Promise<T> {
    const headers: Record<string, string> = {};
    if (this.token && !options.bootstrap) headers["X-Vertoria-Token"] = this.token;
    Object.assign(headers, options.headers);
    if (options.body !== undefined) headers["Content-Type"] = "application/json";
    let response: Response;
    try {
      response = await fetch(path, { method: options.method ?? "GET", headers, ...(options.body === undefined ? {} : { body: JSON.stringify(options.body) }) });
    } catch {
      throw new ApiError("No fue posible conectar con el servidor local.", "SERVER_UNAVAILABLE", 0);
    }
    const payload = await response.json() as Envelope<T> | { error: { code: string; message: string; details?: unknown } };
    if (!response.ok || !("data" in payload)) {
      const error = "error" in payload ? payload.error : { code: "INVALID_RESPONSE", message: "Respuesta inesperada del servidor." };
      throw new ApiError(error.message, error.code, response.status, error.details);
    }
    return payload.data;
  }
}

/** Shared browser API client so embedded workspaces reuse the application's token and project session. */
export const vertoriaApi = new VertoriaApi();

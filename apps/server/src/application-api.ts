import { createHash, randomBytes, timingSafeEqual, randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { extname, isAbsolute, resolve } from "node:path";
import { isIP } from "node:net";
import { z } from "zod";
import { ProjectCreationError, ProjectOpenError, StudioError } from "../../../packages/core/src/application/errors.js";
import { CreateProject } from "../../../packages/core/src/application/create-project.js";
import { LocalProjectCreator } from "../../../packages/core/src/infrastructure/create-local-project.js";
import { legacyChapterSourceReferences, openLocalProject, type LocalProjectSession } from "../../../packages/core/src/infrastructure/open-local-project.js";
import { productionStatuses, type Episode } from "../../../packages/core/src/domain/production-entities.js";
import { resolveAssetId, type RelativeProjectPath } from "../../../packages/core/src/domain/model.js";
import type { LocalDirectoryPicker, LocalFilePicker } from "./local-directory-picker.js";
import { WindowsDirectoryPicker, WindowsSourceFilePicker } from "./local-directory-picker.js";
import { defaultAppDataDirectory, FileRecentProjectsStore, recentProjectId, type RecentProjectsStore } from "./recent-projects-store.js";
import { SourceLibraryError } from "../../../packages/core/src/infrastructure/sources/local-source-library.js";
import { ExistingNarrativeSourceAdoptionError } from "../../../packages/core/src/application/adopt-existing-narrative-sources.js";
import { ProjectDiscoveryError } from "../../../packages/core/src/infrastructure/project-discovery-store.js";
import { NarrativeEntityError } from "../../../packages/core/src/infrastructure/narrative-entity-store.js";
import { NarrativeEntityTypeSchema, type NarrativeEntityType } from "../../../packages/core/src/domain/narrative-entities.js";
import { FactPredicateSchema, FactValueSchema } from "../../../packages/core/src/domain/narrative-canon-review.js";
import { NarrativeCanonReviewError } from "../../../packages/core/src/infrastructure/narrative-canon-review-store.js";
import { ProjectBibleError } from "../../../packages/core/src/infrastructure/project-bible-store.js";
import { AdaptationStrategyError } from "../../../packages/core/src/infrastructure/adaptation-strategy-store.js";
import { AdaptationFidelitySchema, AdaptationStrategyInputSchema } from "../../../packages/core/src/domain/adaptation-strategy.js";
import { NarrativeIdentityInputSchema, NarrativeIdentitySchema, NarrativeRelationshipInputSchema, NarrativeRelationshipSchema, RelationshipTypeDefinitionSchema, RelationshipTypeInputBaseSchema, RelationshipTypeInputSchema } from "../../../packages/core/src/domain/narrative-identities.js";
import { NarrativeIdentityError, type IdentityInput, type RelationshipInput, type RelationshipTypeInput } from "../../../packages/core/src/application/narrative-identity-service.js";
import { NarrativeTimelineError } from "../../../packages/core/src/infrastructure/narrative-timeline-store.js";
import { NarrativeTimelineEntryBaseSchema, NarrativeTimelineInputSchema, NarrativeTimelinePatchSchema } from "../../../packages/core/src/domain/narrative-timeline.js";
import { detectProjectKind } from "../../../packages/core/src/infrastructure/project-kind.js";
import { createNativeWorkingCopy } from "../../../packages/core/src/infrastructure/storage/create-native-working-copy.js";
import type { NarrativeReasoningProvider } from "../../../packages/core/src/application/narrative-fact-ai.js";
import { LocalFixtureVideoProvider, VideoGenerationError, VideoGenerationService } from "../../../packages/core/src/application/video-generation.js";
import { LocalProjectStorage } from "../../../packages/core/src/infrastructure/storage/local-project-storage.js";
import { EVOLINK_VIDEO_MODELS, getEvoLinkVideoModel } from "../../../packages/core/src/domain/evolink-video.js";
import { EvoLinkProviderError, EvoLinkVideoProvider } from "../../../packages/core/src/infrastructure/evolink-video-provider.js";
import { EvoLinkVideoGeneration, type RealVideoParameters, type ReferenceFileChoice } from "./evolink-video-generation.js";
import { WritingDocumentStore, WritingDocumentStoreError, WRITING_DOCX_MIME } from "./writing-document-store.js";
import { WritingEditorialStore, WritingEditorialStoreError } from "./writing-editorial-store.js";
import { WritingConcurrency, WritingConcurrencyError } from "./writing-concurrency.js";

const apiPrefix = "/api/v1";
const rootSchema = z.string().min(1).max(32768);
const modeSchema = z.enum(["READ_ONLY", "READ_WRITE"]);
const createProjectSchema = z.object({
  displayName: z.string().min(1).max(160),
  parentDirectory: z.string().min(1).max(32768),
  folderName: z.string().min(1).max(240),
}).strict();
const sourceImportSchema = z.object({ sourcePath: z.string().min(1).max(32768) }).strict();
const codeSchema = z.string().regex(/^[A-Z][A-Z0-9_-]{0,31}$/);
const nullableText = z.string().max(20_000).nullable();
const optionalNullableText = nullableText.optional();
const statusSchema = z.enum(productionStatuses);
const screenplaySchema = z.object({ heading: z.string().trim().min(1).max(240), blocks: z.array(z.object({ type: z.enum(["ACTION", "CHARACTER", "DIALOGUE", "PARENTHETICAL"]), text: z.string().max(10_000) }).strict()).max(200), estimatedDurationSeconds: z.number().int().min(0).max(86_400).nullable() }).strict();
const episodeCreateSchema = z.object({
  code: codeSchema,
  title: optionalNullableText,
  description: optionalNullableText,
  status: statusSchema.optional(),
  adaptationBreakdown: z.object({ link: z.object({ projectId: z.string().min(1), workId: z.string().min(1), strategyId: z.string().min(1), editorialWorkId: z.uuid() }).strict(), episodeNumber: z.number().int().positive(), sourceNodeIds: z.array(z.uuid()).min(1) }).strict().optional(),
}).strict();
const episodePatchSchema = z.object({
  expectedVersion: z.number().int().positive(),
  patch: z.object({ title: optionalNullableText, description: optionalNullableText, status: statusSchema.optional(), adaptationBreakdown: episodeCreateSchema.shape.adaptationBreakdown })
    .strict().refine((value) => Object.keys(value).length > 0),
}).strict();
const sceneCreateSchema = z.object({
  code: codeSchema,
  title: optionalNullableText,
  description: optionalNullableText,
  status: statusSchema.optional(),
  order: z.number().int().nonnegative(),
  dramaticPurpose: nullableText.optional(),
  narrativeOriginNodeId: z.uuid().nullable().optional(),
}).strict();
const scenePatchSchema = z.object({
  expectedVersion: z.number().int().positive(),
  patch: z.object({ title: optionalNullableText, description: optionalNullableText, status: statusSchema.optional(), order: z.number().int().nonnegative().optional(), dramaticPurpose: nullableText.optional(), narrativeOriginNodeId: z.uuid().nullable().optional(), screenplay: screenplaySchema.optional() })
    .strict().refine((value) => Object.keys(value).length > 0),
}).strict();
const shotCreateSchema = z.object({
  code: codeSchema,
  description: z.string().min(1).max(20_000),
  status: statusSchema.optional(),
  order: z.number().int().nonnegative(),
  durationMs: z.number().int().nonnegative().nullable().optional(),
}).strict();
const shotPatchSchema = z.object({
  expectedVersion: z.number().int().positive(),
  patch: z.object({
    description: z.string().min(1).max(20_000).optional(),
    status: statusSchema.optional(),
    order: z.number().int().nonnegative().optional(),
    durationMs: z.number().int().nonnegative().nullable().optional(),
  }).strict().refine((value) => Object.keys(value).length > 0),
}).strict();
const referenceFileChoiceSchema = z.object({
  assetId: z.string().min(1).max(160),
  path: z.string().min(1).max(1000),
  sha256: z.string().regex(/^[a-f0-9]{64}$/i),
  provenance: z.enum(["REGISTERED_PATH", "MIGRATION_INVENTORY"]).optional(),
}).strict();
const videoShotCreateSchema = z.object({
  name: z.string().trim().min(1).max(200).optional(),
  prompt: z.string().trim().min(1).max(5000),
  referenceAssetId: z.string().min(1).max(160),
  durationSeconds: z.number().int().positive().max(60).nullable(),
  aspectRatio: z.enum(["9:16", "16:9"]).default("9:16"),
  referenceAssetIds: z.array(z.string().min(1).max(160)).max(8).optional(),
  referenceFiles: z.array(referenceFileChoiceSchema).max(8).optional(),
  modelId: z.string().min(1).max(160).optional(),
  quality: z.string().max(80).optional(),
  generateAudio: z.boolean().optional(),
  adaptationLink: z.object({ workId: z.string().min(1).max(160), strategyId: z.string().min(1).max(160), narrativeOriginNodeId: z.uuid().optional() }).strict().optional(),
}).strict();
const videoParametersSchema = z.object({ duration: z.number().int().positive(), quality: z.string().min(1).max(16), aspectRatio: z.string().min(1).max(16), generateAudio: z.boolean() }).strict();
const videoEstimateSchema = z.object({ shotId: z.uuid(), modelId: z.string().min(1).max(160), parameters: videoParametersSchema, referenceAssetIds: z.array(z.string().min(1).max(160)).max(8).default([]), referenceFiles: z.array(referenceFileChoiceSchema).max(8).default([]) }).strict();
const videoPreflightSchema = z.object({ prompt: z.string().trim().min(1).max(5000), modelId: z.string().min(1).max(160), parameters: videoParametersSchema, referenceAssetIds: z.array(z.string().min(1).max(160)).max(30), referenceFiles: z.array(referenceFileChoiceSchema).max(8).default([]) }).strict();
const videoSubmitSchema = videoEstimateSchema.extend({ estimateId: z.string().regex(/^[a-f0-9]{64}$/), confirmCost: z.literal(true) }).strict();
const entityReviewSchema=z.object({decision:z.enum(["ACCEPTED","REJECTED"]),type:NarrativeEntityTypeSchema.optional(),displayName:z.string().trim().min(1).max(200).optional()}).strict();
const entityCorrectionSchema=z.object({type:NarrativeEntityTypeSchema.optional(),displayName:z.string().trim().min(1).max(200).optional()}).strict().refine(value=>Object.keys(value).length>0);
const factReviewSchema=z.object({action:z.enum(["ACCEPT","CONFIRM","REJECT"])}).strict();
const manualFactSchema=z.object({subjectEntityId:z.string().uuid(),predicate:FactPredicateSchema,customPredicate:z.string().trim().min(1).max(80).optional(),value:FactValueSchema,evidenceId:z.string().regex(/^NEV_[a-f0-9]{32}$/).optional(),note:z.string().max(2000).optional()}).strict().refine(item=>item.predicate==="CUSTOM"?Boolean(item.customPredicate):item.customPredicate===undefined,"customPredicate must match CUSTOM predicate");
const conflictResolutionSchema=z.object({kind:z.enum(["CONFIRM_FACT","KEEP_CONTEXTUAL","DISMISS"]),selectedFactCandidateId:z.string().regex(/^NFC_[a-f0-9]{32}$/).optional(),rationale:z.string().max(2000).optional()}).strict().refine(item=>item.kind==="CONFIRM_FACT"?Boolean(item.selectedFactCandidateId):item.selectedFactCandidateId===undefined,"selectedFactCandidateId is required only to confirm a fact");
const bibleNoteSchema=z.object({scope:z.enum(["PROJECT","WORK","ENTITY"]),workId:z.string().min(1).optional(),entityId:z.string().uuid().optional(),text:z.string().min(1).max(10000),sectionTitle:z.string().trim().min(1).max(120).optional(),sectionOrder:z.number().int().nonnegative().optional()}).strict().superRefine((note,ctx)=>{if(note.scope==="WORK"&&!note.workId)ctx.addIssue({code:"custom",path:["workId"],message:"workId required"});if(note.scope==="ENTITY"&&!note.entityId)ctx.addIssue({code:"custom",path:["entityId"],message:"entityId required"});if(note.scope==="PROJECT"&&(note.workId||note.entityId||note.sectionTitle!==undefined||note.sectionOrder!==undefined))ctx.addIssue({code:"custom",path:["scope"],message:"project note cannot reference a work, entity, or Wiki section"});if(note.sectionOrder!==undefined&&note.sectionTitle===undefined)ctx.addIssue({code:"custom",path:["sectionOrder"],message:"sectionOrder requires sectionTitle"});});
const bibleNotePatchSchema=z.object({text:z.string().min(1).max(10000).optional(),expectedRevision:z.number().int().positive().optional(),title:z.string().trim().min(1).max(120).optional(),order:z.number().int().nonnegative().optional()}).strict().refine(value=>Object.keys(value).some(key=>key!=="expectedRevision"));
const bibleSectionReorderSchema=z.object({entityId:z.string().uuid(),orderedNoteIds:z.array(z.string().regex(/^BN_[a-f0-9]{32}$/)),expectedRevisions:z.record(z.string().regex(/^BN_[a-f0-9]{32}$/),z.number().int().positive())}).strict();
const adaptationCreateSchema=z.object({workId:z.string().min(1)}).strict();
const adaptationPresetSchema=z.object({fidelity:AdaptationFidelitySchema}).strict();
const identityResponseSchema = NarrativeIdentitySchema.extend({ revisionTag: z.string().min(1) });
const identityCreateSchema = NarrativeIdentityInputSchema.extend({ idempotencyKey: z.string().trim().min(1).max(200) }).strict();
const identityPatchSchema = z.object({ expectedRevision: z.string().min(1), patch: z.object({ type:z.string().min(1).optional(), customTypeLabel:z.string().min(1).optional(), primaryName:z.string().trim().min(1).max(200).optional(), aliases:z.array(z.string().trim().min(1).max(200)).optional(), description:z.string().max(20_000).optional(), workIds:z.array(z.string().min(1)).optional(), provenance:z.array(z.string().min(1)).optional(), evidenceRefs:z.array(z.string().min(1)).optional() }).strict().refine(value=>Object.keys(value).length>0) }).strict();
const relationshipTypePatchSchema = z.object({ expectedRevision:z.number().int().positive(), patch:RelationshipTypeInputBaseSchema.partial().refine(value=>Object.keys(value).length>0) }).strict();
const relationshipPatchSchema = z.object({ expectedRevision:z.number().int().positive(), patch:z.object({ relationshipTypeId:z.string().uuid().optional(), participants:z.array(z.object({identityId:z.string().uuid(),role:z.string().trim().min(1).max(120)}).strict()).min(2).optional(), direction:z.enum(["DIRECTED","SYMMETRIC"]).optional(), workIds:z.array(z.string().min(1)).optional(), description:z.string().max(20_000).optional(), period:z.object({label:z.string().min(1).max(200).optional(),start:z.string().max(100).optional(),end:z.string().max(100).optional()}).strict().optional(), evidenceRefs:z.array(z.string().min(1)).optional(), provenance:z.array(z.string().min(1)).optional(), editorialStatus:z.enum(["DRAFT","SUGGESTED","REVIEWED","ACCEPTED_EDITORIALLY","REJECTED","CONFLICTING"]).optional() }).strict().refine(value=>Object.keys(value).length>0) }).strict();
const relationshipCreateSchema = NarrativeRelationshipInputSchema;

export type ApiRequest = {
  method: string;
  url: string;
  headers: Record<string, string | string[] | undefined>;
  body?: unknown;
};
export type ApiResponse = { statusCode: number; body: Record<string, unknown>; bytes?: Uint8Array; contentType?: string; etag?: string };
export type ApplicationApiOptions = {
  token?: string;
  openProject?: typeof openLocalProject;
  log?: (event: string) => void;
  directoryPicker?: LocalDirectoryPicker;
  filePicker?: LocalFilePicker;
  createProject?: CreateProject;
  recentProjectsStore?: RecentProjectsStore;
  narrativeReasoningProvider?: NarrativeReasoningProvider;
  videoFixturePath?: string;
  evolinkApiKey?: string;
  evolinkFetcher?: typeof fetch;
};

type RuntimeProjectSession = {
  id: string;
  root: string;
  openedAt: string;
  project: LocalProjectSession;
  projectIdentity: string;
};

/** Application boundary for the local HTTP adapter. Project roots exist only here at runtime. */
export class VertoriaApplicationApi {
  readonly token: string;
  private readonly sessions = new Map<string, RuntimeProjectSession>();
  private readonly writingConcurrency = new WritingConcurrency();
  private readonly recoveredVisualsBySession = new Map<string, Promise<RecoveredVisual[]>>();
  private readonly sourceHashPathsBySession = new Map<string, Promise<Map<string, RelativeProjectPath[]>>>();
  private readonly openProject: typeof openLocalProject;
  private readonly directoryPicker: LocalDirectoryPicker;
  private readonly filePicker: LocalFilePicker;
  private readonly createProjectUseCase: CreateProject;
  private readonly recentProjects: RecentProjectsStore;
  private readonly videoFixturePath: string;
  private readonly videoQuotes = new Map<string, { sessionId: string; inputHash: string; expiresAt: number; estimate: import("../../../packages/core/src/infrastructure/evolink-video-provider.js").EvoLinkEstimate }>();

  constructor(private readonly options: ApplicationApiOptions = {}) {
    this.token = options.token ?? randomBytes(32).toString("hex");
    this.openProject = options.openProject ?? openLocalProject;
    this.directoryPicker = options.directoryPicker ?? new WindowsDirectoryPicker();
    this.filePicker = options.filePicker ?? new WindowsSourceFilePicker();
    this.createProjectUseCase = options.createProject ?? new CreateProject(new LocalProjectCreator());
    this.recentProjects = options.recentProjectsStore ?? new FileRecentProjectsStore(defaultAppDataDirectory());
    this.videoFixturePath = resolve(options.videoFixturePath ?? "apps/server/src/resources/video-simulation-fixture.mp4");
  }

  async handle(request: ApiRequest): Promise<ApiResponse> {
    try {
      if (!validHost(request.headers.host) || !validOrigin(request.headers.origin, request.headers.host)) {
        return failure(403, "ORIGIN_NOT_ALLOWED", "Request origin is not allowed");
      }

      const url = new URL(request.url, "http://localhost");
      if (request.method === "GET" && url.pathname === "/health") {
        return success({ status: "ok" });
      }
      if (request.method === "GET" && url.pathname === `${apiPrefix}/bootstrap`) {
        if (typeof request.headers.origin !== "string" || !validOrigin(request.headers.origin, request.headers.host)) {
          return failure(403, "ORIGIN_NOT_ALLOWED", "Bootstrap is available only to the local UI origin");
        }
        return success({ token: this.token });
      }
      if (!url.pathname.startsWith(apiPrefix)) return failure(404, "NOT_FOUND", "Route not found");
      if (!this.hasValidToken(request.headers["x-vertoria-token"])) {
        return failure(401, "INVALID_LOCAL_TOKEN", "A valid local session token is required");
      }
      if (request.method === "POST" && url.pathname === `${apiPrefix}/project-directory/pick`) {
        return success({ projectRoot: await this.directoryPicker.pickProjectDirectory() });
      }
      if (request.method === "POST" && url.pathname === `${apiPrefix}/source-file/pick`) {
        return success({ sourcePath: await this.filePicker.pickSourceFile() });
      }
      if (request.method === "POST" && url.pathname === `${apiPrefix}/projects`) return await this.createNewProject(request.body);
      if (request.method === "POST" && url.pathname === `${apiPrefix}/projects/inspect`) return await this.inspectProject(request.body);
      if (request.method === "POST" && url.pathname === `${apiPrefix}/projects/legacy-copy`) return await this.createLegacyWorkingCopy(request.body);
      if (request.method === "GET" && url.pathname === `${apiPrefix}/recent-projects`) return success(await this.listRecentProjects());
      if (request.method === "GET" && url.pathname === `${apiPrefix}/last-project`) return success(await this.lastRecentProject());
      const recentMatch = url.pathname.match(/^\/api\/v1\/recent-projects\/([^/]+)$/);
      if (recentMatch && request.method === "DELETE") {
        const removed = await this.recentProjects.remove(decodeSegment(recentMatch[1]!));
        return removed ? success({ removed: true }) : failure(404, "RECENT_PROJECT_NOT_FOUND", "Recent project was not found");
      }
      const recentOpenMatch = url.pathname.match(/^\/api\/v1\/recent-projects\/([^/]+)\/open$/);
      if (recentOpenMatch && request.method === "POST") return await this.openRecentProject(decodeSegment(recentOpenMatch[1]!));
      if (url.pathname === `${apiPrefix}/projects/open` && request.method === "POST") {
        return await this.openSession(request.body);
      }

      const writingVersionMatch = url.pathname.match(/^\/api\/v1\/projects\/([^/]+)\/writing\/documents\/([^/]+)\/versions(?:\/([^/]+)(?:\/(restore))?)?$/);
      if (writingVersionMatch) {
        const session = this.getSession(decodeSegment(writingVersionMatch[1]!));
        const store = new WritingDocumentStore(session.root);
        const documentId = decodeSegment(writingVersionMatch[2]!);
        const revisionSegment = writingVersionMatch[3];
        const restoreSegment = writingVersionMatch[4];
        if (revisionSegment === undefined && request.method === "GET") return success(await store.listVersions(documentId));
        if (revisionSegment !== undefined) {
          if (!/^[1-9]\d*$/.test(revisionSegment)) throw new ApiError(400, "INVALID_DOCUMENT_VERSION", "Document version must be a positive integer");
          const revision = Number(revisionSegment);
          if (!Number.isSafeInteger(revision)) throw new ApiError(400, "INVALID_DOCUMENT_VERSION", "Document version must be a positive integer");
          if (restoreSegment === "restore" && request.method === "POST") {
            if (session.project.mode !== "READ_WRITE") throw new ApiError(403, "READ_ONLY", "Project session is READ_ONLY");
            const expectedEtag = requiredIfMatch(request.headers["if-match"]);
            const leaseToken = requiredLease(request.headers["x-writing-lease"]);
            const restored = await this.writingConcurrency.withOwner(session.projectIdentity, documentId, session.id, requiredWritingClient(request.headers["x-writing-client"]), leaseToken, () => store.restoreVersion(documentId, revision, expectedEtag));
            return success(restored);
          }
          if (restoreSegment === undefined && request.method === "GET") {
            const opened = await store.openVersion(documentId, revision);
            return { statusCode: 200, body: { data: { document: opened.document, version: opened.version } }, bytes: opened.bytes, contentType: WRITING_DOCX_MIME, etag: opened.version.etag };
          }
        }
      }
      const writingDocumentsMatch = url.pathname.match(/^\/api\/v1\/projects\/([^/]+)\/writing\/documents$/);
      if (writingDocumentsMatch) {
        const session = this.getSession(decodeSegment(writingDocumentsMatch[1]!));
        const store = new WritingDocumentStore(session.root);
        if (request.method === "GET") return success(await store.list());
        if (request.method === "POST") {
          if (session.project.mode !== "READ_WRITE") throw new ApiError(403, "READ_ONLY", "Project session is READ_ONLY");
          const bytes = request.body;
          if (!(bytes instanceof Uint8Array)) throw new ApiError(415, "UNSUPPORTED_MEDIA_TYPE", "A DOCX byte stream is required");
          const name = url.searchParams.get("name") ?? "Documento";
          return success(await store.create(name, bytes), 201);
        }
      }
      const writingControlMatch = url.pathname.match(/^\/api\/v1\/projects\/([^/]+)\/writing\/documents\/([^/]+)\/(lease|handoff)$/);
      if (writingControlMatch) {
        const session = this.getSession(decodeSegment(writingControlMatch[1]!));
        const documentId = decodeSegment(writingControlMatch[2]!);
        const action = writingControlMatch[3]!;
        const store = new WritingDocumentStore(session.root);
        if (action === "lease") {
          if (session.project.mode !== "READ_WRITE") throw new ApiError(403, "READ_ONLY", "Project session is READ_ONLY");
          if (request.method === "POST") {
            await store.open(documentId);
            const parsed = z.object({ clientId: z.string().min(16).max(128) }).strict().safeParse(request.body);
            if (!parsed.success) return validationFailure(parsed.error);
            return success(await this.writingConcurrency.acquire(session.projectIdentity, documentId, session.id, parsed.data.clientId), 201);
          }
          if (request.method === "PUT") return success(await this.writingConcurrency.renew(session.projectIdentity, documentId, session.id, requiredWritingClient(request.headers["x-writing-client"]), requiredLease(request.headers["x-writing-lease"])));
          if (request.method === "DELETE") {
            await this.writingConcurrency.release(session.projectIdentity, documentId, session.id, requiredWritingClient(request.headers["x-writing-client"]), requiredLease(request.headers["x-writing-lease"]));
            return success({ released: true });
          }
        }
        if (action === "handoff" && request.method === "POST") {
          if (session.project.mode !== "READ_WRITE") throw new ApiError(403, "READ_ONLY", "Project session is READ_ONLY");
          const parsed = z.object({ expectedEtag: z.string().regex(/^[a-f0-9]{64}$/i), recipientClientId: z.string().trim().min(1).max(200), flushConfirmed: z.literal(true) }).strict().safeParse(request.body);
          if (!parsed.success) return validationFailure(parsed.error);
          const opened = await store.open(documentId);
          const result = await this.writingConcurrency.createTicket(session.projectIdentity, documentId, session.id, requiredWritingClient(request.headers["x-writing-client"]), requiredLease(request.headers["x-writing-lease"]), parsed.data.expectedEtag, opened.document.etag, parsed.data.recipientClientId);
          return success(result, 201);
        }
        if (action === "handoff" && request.method === "DELETE") {
          const parsed = z.object({ ticket: z.string().min(32).max(128) }).strict().safeParse(request.body);
          if (!parsed.success) return validationFailure(parsed.error);
          return success({ revoked: this.writingConcurrency.revokeTicket(parsed.data.ticket, session.id) });
        }
      }
      const consumeWritingHandoff = url.pathname.match(/^\/api\/v1\/projects\/([^/]+)\/writing\/handoff\/consume$/);
      if (consumeWritingHandoff && request.method === "POST") {
        const target = this.getSession(decodeSegment(consumeWritingHandoff[1]!));
        if (target.project.mode !== "READ_WRITE") throw new ApiError(403, "READ_ONLY", "A READ_ONLY session cannot receive editing ownership");
        const parsed = z.object({ ticket: z.string().min(32).max(128), recipientClientId: z.string().trim().min(1).max(200), documentId: z.string().uuid() }).strict().safeParse(request.body);
        if (!parsed.success) return validationFailure(parsed.error);
        const opened = await new WritingDocumentStore(target.root).open(parsed.data.documentId);
        const lease = await this.writingConcurrency.consumeTicket(parsed.data.ticket, parsed.data.recipientClientId, target.id, target.projectIdentity, parsed.data.documentId, opened.document.etag);
        return success(lease, 201);
      }
      const writingCollectionMatch = url.pathname.match(/^\/api\/v1\/projects\/([^/]+)\/writing\/collection$/);
      const sourceWorkLinkMatch = url.pathname.match(/^\/api\/v1\/projects\/([^/]+)\/writing\/collection\/link-source-work$/);
      if (sourceWorkLinkMatch && request.method === "POST") return await this.linkExistingSourceWork(decodeSegment(sourceWorkLinkMatch[1]!), request.body);
      if (writingCollectionMatch) {
        const session = this.getSession(decodeSegment(writingCollectionMatch[1]!));
        const documents = await new WritingDocumentStore(session.root).list();
        const sourceDocuments = await session.project.sources.list();
        const store = new WritingEditorialStore(session.root);
        if (request.method === "GET") return success(await store.read(new Set(documents.map((document) => document.id)), new Set(sourceDocuments.map((source) => source.sourceId))));
        if (request.method === "PUT") {
          if (session.project.mode !== "READ_WRITE") throw new ApiError(403, "READ_ONLY", "Project session is READ_ONLY");
          const parsed = z.object({ expectedRevision: z.number().int().nonnegative(), collection: z.unknown() }).strict().safeParse(request.body);
          if (!parsed.success) return validationFailure(parsed.error);
          return success(await store.update(parsed.data.expectedRevision, parsed.data.collection, new Set(documents.map((document) => document.id)), new Set(sourceDocuments.map((source) => source.sourceId))));
        }
      }
      const writingDocumentMatch = url.pathname.match(/^\/api\/v1\/projects\/([^/]+)\/writing\/documents\/([^/]+)$/);
      if (writingDocumentMatch) {
        const session = this.getSession(decodeSegment(writingDocumentMatch[1]!));
        const store = new WritingDocumentStore(session.root);
        const documentId = decodeSegment(writingDocumentMatch[2]!);
        if (request.method === "GET") {
          const opened = await store.open(documentId);
          return { statusCode: 200, body: {}, bytes: opened.bytes, contentType: WRITING_DOCX_MIME, etag: opened.document.etag };
        }
        if (request.method === "PUT") {
          if (session.project.mode !== "READ_WRITE") throw new ApiError(403, "READ_ONLY", "Project session is READ_ONLY");
          const bytes = request.body;
          if (!(bytes instanceof Uint8Array)) throw new ApiError(415, "UNSUPPORTED_MEDIA_TYPE", "A DOCX byte stream is required");
          const etag = requiredIfMatch(request.headers["if-match"]);
          const leaseToken = requiredLease(request.headers["x-writing-lease"]);
          const document = await this.writingConcurrency.withOwner(session.projectIdentity, documentId, session.id, requiredWritingClient(request.headers["x-writing-client"]), leaseToken, () => store.save(documentId, bytes, etag));
          return { ...success(document), etag: document.etag };
        }
        if (request.method === "PATCH") {
          if (session.project.mode !== "READ_WRITE") throw new ApiError(403, "READ_ONLY", "Project session is READ_ONLY");
          const parsed = z.object({ name: z.string().trim().min(1).max(120) }).strict().safeParse(request.body);
          if (!parsed.success) return validationFailure(parsed.error);
          const leaseToken = requiredLease(request.headers["x-writing-lease"]);
          const expectedEtag = requiredIfMatch(request.headers["if-match"]);
          return success(await this.writingConcurrency.withOwner(session.projectIdentity, documentId, session.id, requiredWritingClient(request.headers["x-writing-client"]), leaseToken, async () => {
            const current = await store.open(documentId);
            if (current.document.etag !== expectedEtag) throw new WritingDocumentStoreError(409, "DOCUMENT_SAVE_CONFLICT", "The document changed since it was opened; reload before renaming");
            return store.rename(documentId, parsed.data.name);
          }));
        }
        if (request.method === "DELETE") throw new ApiError(409, "DOCUMENT_ARCHIVE_REQUIRED", "Documents cannot be deleted through the editor; archive support is not part of this phase");
      }

      const projectMatch = url.pathname.match(/^\/api\/v1\/projects\/([^/]+)$/);
      if (projectMatch && request.method === "GET") {
        return await this.projectSummary(decodeSegment(projectMatch[1]!));
      }
      const closeMatch = url.pathname.match(/^\/api\/v1\/projects\/([^/]+)$/);
      if (closeMatch && request.method === "DELETE") {
        return await this.closeSession(decodeSegment(closeMatch[1]!));
      }
      const canonMatch = url.pathname.match(/^\/api\/v1\/projects\/([^/]+)\/canon$/);
      if (canonMatch && request.method === "GET") return this.canon(decodeSegment(canonMatch[1]!));
      const canonContentMatch = url.pathname.match(/^\/api\/v1\/projects\/([^/]+)\/canon\/([^/]+)\/content$/);
      if (canonContentMatch && request.method === "GET") return await this.canonContent(decodeSegment(canonContentMatch[1]!), decodeSegment(canonContentMatch[2]!));
      const assetsMatch = url.pathname.match(/^\/api\/v1\/projects\/([^/]+)\/assets$/);
      if (assetsMatch && request.method === "GET") return this.assets(decodeSegment(assetsMatch[1]!));
      const assetMatch = url.pathname.match(/^\/api\/v1\/projects\/([^/]+)\/assets\/([^/]+)$/);
      if (assetMatch && request.method === "GET") return this.asset(decodeSegment(assetMatch[1]!), decodeSegment(assetMatch[2]!));
      const assetPreviewMatch = url.pathname.match(/^\/api\/v1\/projects\/([^/]+)\/assets\/([^/]+)\/preview$/);
      if (assetPreviewMatch && request.method === "GET") return await this.assetPreview(decodeSegment(assetPreviewMatch[1]!), decodeSegment(assetPreviewMatch[2]!));
      const recoveredPreviewMatch = url.pathname.match(/^\/api\/v1\/projects\/([^/]+)\/recovered-visuals(?:\/([^/]+)\/preview)?$/);
      if (recoveredPreviewMatch && request.method === "GET") return recoveredPreviewMatch[2] ? await this.recoveredVisualPreview(decodeSegment(recoveredPreviewMatch[1]!), decodeSegment(recoveredPreviewMatch[2]!)) : await this.recoveredVisuals(decodeSegment(recoveredPreviewMatch[1]!));
      const videoShotsMatch = url.pathname.match(/^\/api\/v1\/projects\/([^/]+)\/video-generation\/shots$/);
      if (videoShotsMatch && request.method === "GET") return await this.videoShots(decodeSegment(videoShotsMatch[1]!));
      if (videoShotsMatch && request.method === "POST") return await this.createVideoShot(decodeSegment(videoShotsMatch[1]!), request.body);
      const videoCatalogMatch = url.pathname.match(/^\/api\/v1\/projects\/([^/]+)\/video-generation\/models$/);
      if (videoCatalogMatch && request.method === "GET") { this.getSession(decodeSegment(videoCatalogMatch[1]!)); return success(EVOLINK_VIDEO_MODELS); }
      const videoRuntimeMatch = url.pathname.match(/^\/api\/v1\/projects\/([^/]+)\/video-generation\/runtime$/);
      if (videoRuntimeMatch && request.method === "GET") { this.getSession(decodeSegment(videoRuntimeMatch[1]!)); return success({ provider: "evolink", runtimeCredentialAvailable: Boolean(this.evolinkKey()) }); }
      const videoEstimateMatch = url.pathname.match(/^\/api\/v1\/projects\/([^/]+)\/video-generation\/estimate$/);
      if (videoEstimateMatch && request.method === "POST") return await this.estimateVideo(decodeSegment(videoEstimateMatch[1]!), request.body);
      const videoPreflightMatch = url.pathname.match(/^\/api\/v1\/projects\/([^/]+)\/video-generation\/preflight-estimate$/);
      if (videoPreflightMatch && request.method === "POST") return await this.preflightVideo(decodeSegment(videoPreflightMatch[1]!), request.body);
      const videoGenerateMatch = url.pathname.match(/^\/api\/v1\/projects\/([^/]+)\/video-generation\/generate$/);
      if (videoGenerateMatch && request.method === "POST") return await this.generateRealVideo(decodeSegment(videoGenerateMatch[1]!), request.body);
      const videoSimulateMatch = url.pathname.match(/^\/api\/v1\/projects\/([^/]+)\/video-generation\/shots\/([^/]+)\/simulate$/);
      if (videoSimulateMatch && request.method === "POST") return await this.simulateVideoGeneration(decodeSegment(videoSimulateMatch[1]!), decodeSegment(videoSimulateMatch[2]!));
      const videoJobsListMatch = url.pathname.match(/^\/api\/v1\/projects\/([^/]+)\/video-generation\/jobs$/);
      if (videoJobsListMatch && request.method === "GET") return await this.videoJobs(decodeSegment(videoJobsListMatch[1]!));
      const videoJobResultMatch = url.pathname.match(/^\/api\/v1\/projects\/([^/]+)\/video-generation\/jobs\/([^/]+)\/result$/);
      if (videoJobResultMatch && request.method === "GET") return await this.videoJobResult(decodeSegment(videoJobResultMatch[1]!), decodeSegment(videoJobResultMatch[2]!));
      const videoJobRetryImportMatch = url.pathname.match(/^\/api\/v1\/projects\/([^/]+)\/video-generation\/jobs\/([^/]+)\/retry-import$/);
      if (videoJobRetryImportMatch && request.method === "POST") return await this.retryImportVideoJob(decodeSegment(videoJobRetryImportMatch[1]!), decodeSegment(videoJobRetryImportMatch[2]!), request.body);
      const videoJobMatch = url.pathname.match(/^\/api\/v1\/projects\/([^/]+)\/video-generation\/jobs\/([^/]+)$/);
      if (videoJobMatch && request.method === "GET") return await this.videoJob(decodeSegment(videoJobMatch[1]!), decodeSegment(videoJobMatch[2]!));
      const voicesMatch = url.pathname.match(/^\/api\/v1\/projects\/([^/]+)\/voices$/);
      if (voicesMatch && request.method === "GET") return this.voices(decodeSegment(voicesMatch[1]!));
      const voiceMatch = url.pathname.match(/^\/api\/v1\/projects\/([^/]+)\/voices\/([^/]+)$/);
      if (voiceMatch && request.method === "GET") return this.voice(decodeSegment(voiceMatch[1]!), decodeSegment(voiceMatch[2]!));
      const voiceAudioMatch = url.pathname.match(/^\/api\/v1\/projects\/([^/]+)\/voices\/([^/]+)\/audio$/);
      if (voiceAudioMatch && request.method === "GET") return await this.voiceAudio(decodeSegment(voiceAudioMatch[1]!), decodeSegment(voiceAudioMatch[2]!));

      const sourcesMatch = url.pathname.match(/^\/api\/v1\/projects\/([^/]+)\/sources$/);
      const sourceAdoptionMatch = url.pathname.match(/^\/api\/v1\/projects\/([^/]+)\/sources\/adoption$/);
      if (sourceAdoptionMatch && request.method === "GET") return await this.previewExistingNarrativeSources(decodeSegment(sourceAdoptionMatch[1]!));
      if (sourceAdoptionMatch && request.method === "POST") return await this.adoptExistingNarrativeSources(decodeSegment(sourceAdoptionMatch[1]!));
      if (sourcesMatch && request.method === "GET") return await this.sources(decodeSegment(sourcesMatch[1]!));
      if (sourcesMatch && request.method === "POST") return await this.importSource(decodeSegment(sourcesMatch[1]!), request.body);
      const normalizedSourceMatch = url.pathname.match(/^\/api\/v1\/projects\/([^/]+)\/sources\/([^/]+)\/normalized$/);
      if (normalizedSourceMatch && request.method === "GET") return await this.normalizedSource(decodeSegment(normalizedSourceMatch[1]!), decodeSegment(normalizedSourceMatch[2]!));
      if (normalizedSourceMatch && request.method === "POST") return await this.normalizeSource(decodeSegment(normalizedSourceMatch[1]!), decodeSegment(normalizedSourceMatch[2]!));
      const sourcePreviewMatch = url.pathname.match(/^\/api\/v1\/projects\/([^/]+)\/sources\/([^/]+)\/preview$/);
      if (sourcePreviewMatch && request.method === "GET") return await this.sourcePreview(decodeSegment(sourcePreviewMatch[1]!), decodeSegment(sourcePreviewMatch[2]!));
      const discoveryMatch = url.pathname.match(/^\/api\/v1\/projects\/([^/]+)\/discovery$/);
      if (discoveryMatch && request.method === "GET") return await this.projectDiscovery(decodeSegment(discoveryMatch[1]!));
      if (discoveryMatch && request.method === "POST") return await this.runProjectDiscovery(decodeSegment(discoveryMatch[1]!));
      const discoveryWorkMatch=url.pathname.match(/^\/api\/v1\/projects\/([^/]+)\/discovery\/works$/);
      if(discoveryWorkMatch&&request.method==="POST")return await this.confirmDiscoveryWork(decodeSegment(discoveryWorkMatch[1]!),request.body);
      const discoveryReviewMatch = url.pathname.match(/^\/api\/v1\/projects\/([^/]+)\/discovery\/candidates\/([^/]+)\/review$/);
      if (discoveryReviewMatch && request.method === "POST") return await this.reviewDiscovery(decodeSegment(discoveryReviewMatch[1]!), decodeSegment(discoveryReviewMatch[2]!), request.body);
      const entityExtractionMatch=url.pathname.match(/^\/api\/v1\/projects\/([^/]+)\/entity-extraction$/);
      if(entityExtractionMatch&&request.method==="GET")return await this.entityExtraction(decodeSegment(entityExtractionMatch[1]!));
      if(entityExtractionMatch&&request.method==="POST")return await this.extractEntities(decodeSegment(entityExtractionMatch[1]!));
      const entityReviewMatch=url.pathname.match(/^\/api\/v1\/projects\/([^/]+)\/entity-extraction\/candidates\/([^/]+)\/review$/);
      if(entityReviewMatch&&request.method==="POST")return await this.reviewEntityCandidate(decodeSegment(entityReviewMatch[1]!),decodeSegment(entityReviewMatch[2]!),request.body);
      const entityCorrectionMatch=url.pathname.match(/^\/api\/v1\/projects\/([^/]+)\/entity-extraction\/candidates\/([^/]+)$/);
      if(entityCorrectionMatch&&request.method==="PATCH")return await this.correctEntityCandidate(decodeSegment(entityCorrectionMatch[1]!),decodeSegment(entityCorrectionMatch[2]!),request.body);
      const sameEntityMatch=url.pathname.match(/^\/api\/v1\/projects\/([^/]+)\/entity-extraction\/candidates\/([^/]+)\/same-entity$/);
      if(sameEntityMatch&&request.method==="POST")return await this.resolveSameEntity(decodeSegment(sameEntityMatch[1]!),decodeSegment(sameEntityMatch[2]!),request.body);
      const mentionAssignmentMatch=url.pathname.match(/^\/api\/v1\/projects\/([^/]+)\/entity-extraction\/candidates\/([^/]+)\/mentions\/([^/]+)$/);
      if(mentionAssignmentMatch&&request.method==="POST")return await this.assignEntityMention(decodeSegment(mentionAssignmentMatch[1]!),decodeSegment(mentionAssignmentMatch[2]!),decodeSegment(mentionAssignmentMatch[3]!),request.body);
      const confirmedEntityMatch=url.pathname.match(/^\/api\/v1\/projects\/([^/]+)\/entity-extraction\/entities\/([^/]+)$/);
      if(confirmedEntityMatch&&request.method==="PATCH")return await this.updateConfirmedEntity(decodeSegment(confirmedEntityMatch[1]!),decodeSegment(confirmedEntityMatch[2]!),request.body);
      const aliasReviewMatch=url.pathname.match(/^\/api\/v1\/projects\/([^/]+)\/entity-extraction\/aliases\/([^/]+)\/review$/);
      if(aliasReviewMatch&&request.method==="POST")return await this.reviewEntityAlias(decodeSegment(aliasReviewMatch[1]!),decodeSegment(aliasReviewMatch[2]!),request.body);
      const identitiesMatch=url.pathname.match(/^\/api\/v1\/projects\/([^/]+)\/narrative-identities$/);
      if(identitiesMatch&&request.method==="GET")return await this.listNarrativeIdentities(decodeSegment(identitiesMatch[1]!),url.searchParams.get("q")??undefined);
      if(identitiesMatch&&request.method==="POST")return await this.createNarrativeIdentity(decodeSegment(identitiesMatch[1]!),request.body);
      const identityMatch=url.pathname.match(/^\/api\/v1\/projects\/([^/]+)\/narrative-identities\/([^/]+)$/);
      if(identityMatch&&request.method==="GET")return await this.getNarrativeIdentity(decodeSegment(identityMatch[1]!),decodeSegment(identityMatch[2]!));
      if(identityMatch&&request.method==="PATCH")return await this.patchNarrativeIdentity(decodeSegment(identityMatch[1]!),decodeSegment(identityMatch[2]!),request.body);
      const relationshipTypesMatch=url.pathname.match(/^\/api\/v1\/projects\/([^/]+)\/narrative-relationship-types$/);
      if(relationshipTypesMatch&&request.method==="GET")return await this.listNarrativeRelationshipTypes(decodeSegment(relationshipTypesMatch[1]!));
      if(relationshipTypesMatch&&request.method==="POST")return await this.createNarrativeRelationshipType(decodeSegment(relationshipTypesMatch[1]!),request.body);
      const relationshipTypeArchiveMatch=url.pathname.match(/^\/api\/v1\/projects\/([^/]+)\/narrative-relationship-types\/([^/]+)\/archive$/);
      if(relationshipTypeArchiveMatch&&request.method==="POST")return await this.archiveNarrativeRelationshipType(decodeSegment(relationshipTypeArchiveMatch[1]!),decodeSegment(relationshipTypeArchiveMatch[2]!),request.body);
      const relationshipTypeMatch=url.pathname.match(/^\/api\/v1\/projects\/([^/]+)\/narrative-relationship-types\/([^/]+)$/);
      if(relationshipTypeMatch&&request.method==="GET")return await this.getNarrativeRelationshipType(decodeSegment(relationshipTypeMatch[1]!),decodeSegment(relationshipTypeMatch[2]!));
      if(relationshipTypeMatch&&request.method==="PATCH")return await this.patchNarrativeRelationshipType(decodeSegment(relationshipTypeMatch[1]!),decodeSegment(relationshipTypeMatch[2]!),request.body);
      const relationshipsMatch=url.pathname.match(/^\/api\/v1\/projects\/([^/]+)\/narrative-relationships$/);
      if(relationshipsMatch&&request.method==="POST")return await this.createNarrativeRelationship(decodeSegment(relationshipsMatch[1]!),request.body);
      const identityRelationshipsMatch=url.pathname.match(/^\/api\/v1\/projects\/([^/]+)\/narrative-identities\/([^/]+)\/relationships$/);
      if(identityRelationshipsMatch&&request.method==="GET")return await this.listNarrativeRelationships(decodeSegment(identityRelationshipsMatch[1]!),decodeSegment(identityRelationshipsMatch[2]!));
      const relationshipMatch=url.pathname.match(/^\/api\/v1\/projects\/([^/]+)\/narrative-relationships\/([^/]+)$/);
      if(relationshipMatch&&request.method==="GET")return await this.getNarrativeRelationship(decodeSegment(relationshipMatch[1]!),decodeSegment(relationshipMatch[2]!));
      if(relationshipMatch&&request.method==="PATCH")return await this.patchNarrativeRelationship(decodeSegment(relationshipMatch[1]!),decodeSegment(relationshipMatch[2]!),request.body);
      const timelineMatch=url.pathname.match(/^\/api\/v1\/projects\/([^/]+)\/narrative-timeline$/);
      if(timelineMatch&&request.method==="GET")return await this.listNarrativeTimeline(decodeSegment(timelineMatch[1]!));
      if(timelineMatch&&request.method==="POST")return await this.createNarrativeTimelineEntry(decodeSegment(timelineMatch[1]!),request.body);
      const timelineEntryMatch=url.pathname.match(/^\/api\/v1\/projects\/([^/]+)\/narrative-timeline\/([^/]+)$/);
      if(timelineEntryMatch&&request.method==="PATCH")return await this.updateNarrativeTimelineEntry(decodeSegment(timelineEntryMatch[1]!),decodeSegment(timelineEntryMatch[2]!),request.body);
      const narrativeFactsMatch=url.pathname.match(/^\/api\/v1\/projects\/([^/]+)\/narrative-facts$/);
      const aiNarrativeFactsMatch=url.pathname.match(/^\/api\/v1\/projects\/([^/]+)\/narrative-facts\/ai$/);
      if(aiNarrativeFactsMatch&&request.method==="GET")return await this.aiNarrativeFactsPreview(decodeSegment(aiNarrativeFactsMatch[1]!));
      if(aiNarrativeFactsMatch&&request.method==="POST")return await this.proposeNarrativeFactsWithAi(decodeSegment(aiNarrativeFactsMatch[1]!),request.body);
      if(narrativeFactsMatch&&request.method==="GET")return await this.narrativeFacts(decodeSegment(narrativeFactsMatch[1]!));
      if(narrativeFactsMatch&&request.method==="POST")return await this.extractNarrativeFacts(decodeSegment(narrativeFactsMatch[1]!));
      const factCandidateReviewMatch=url.pathname.match(/^\/api\/v1\/projects\/([^/]+)\/narrative-facts\/candidates\/([^/]+)\/review$/);
      if(factCandidateReviewMatch&&request.method==="POST")return await this.reviewNarrativeFact(decodeSegment(factCandidateReviewMatch[1]!),decodeSegment(factCandidateReviewMatch[2]!),request.body);
      const manualFactMatch=url.pathname.match(/^\/api\/v1\/projects\/([^/]+)\/narrative-facts\/confirmed$/);
      if(manualFactMatch&&request.method==="POST")return await this.createManualNarrativeFact(decodeSegment(manualFactMatch[1]!),request.body);
      const conflictResolutionMatch=url.pathname.match(/^\/api\/v1\/projects\/([^/]+)\/narrative-facts\/conflicts\/([^/]+)\/resolve$/);
      if(conflictResolutionMatch&&request.method==="POST")return await this.resolveNarrativeConflict(decodeSegment(conflictResolutionMatch[1]!),decodeSegment(conflictResolutionMatch[2]!),request.body);
      const bibleMatch=url.pathname.match(/^\/api\/v1\/projects\/([^/]+)\/bible$/);
      if(bibleMatch&&request.method==="GET")return await this.projectBible(decodeSegment(bibleMatch[1]!));
      const bibleBuildMatch=url.pathname.match(/^\/api\/v1\/projects\/([^/]+)\/bible\/build$/);
      if(bibleBuildMatch&&request.method==="POST")return await this.buildProjectBible(decodeSegment(bibleBuildMatch[1]!));
      const bibleNotesMatch=url.pathname.match(/^\/api\/v1\/projects\/([^/]+)\/bible\/notes$/);
      if(bibleNotesMatch&&request.method==="POST")return await this.createBibleNote(decodeSegment(bibleNotesMatch[1]!),request.body);
      const bibleSectionReorderMatch=url.pathname.match(/^\/api\/v1\/projects\/([^/]+)\/bible\/notes\/reorder$/);
      if(bibleSectionReorderMatch&&request.method==="POST")return await this.reorderBibleSections(decodeSegment(bibleSectionReorderMatch[1]!),request.body);
      const bibleNoteMatch=url.pathname.match(/^\/api\/v1\/projects\/([^/]+)\/bible\/notes\/([^/]+)$/);
      if(bibleNoteMatch&&request.method==="PATCH")return await this.updateBibleNote(decodeSegment(bibleNoteMatch[1]!),decodeSegment(bibleNoteMatch[2]!),request.body);
      if(bibleNoteMatch&&request.method==="DELETE")return await this.deleteBibleNote(decodeSegment(bibleNoteMatch[1]!),decodeSegment(bibleNoteMatch[2]!));
      const adaptationStrategyMatch=url.pathname.match(/^\/api\/v1\/projects\/([^/]+)\/adaptation\/strategy$/);
      if(adaptationStrategyMatch&&request.method==="GET"){const workId=url.searchParams.get("workId");if(!workId)return failure(400,"WORK_ID_REQUIRED","A work ID is required");return await this.getAdaptationStrategy(decodeSegment(adaptationStrategyMatch[1]!),workId);}
      if(adaptationStrategyMatch&&request.method==="POST")return await this.createAdaptationStrategy(decodeSegment(adaptationStrategyMatch[1]!),request.body);
      const adaptationEditorialSourceMatch=url.pathname.match(/^\/api\/v1\/projects\/([^/]+)\/adaptation\/strategy\/([^/]+)\/editorial-source$/);
      if(adaptationEditorialSourceMatch&&request.method==="PUT")return await this.setAdaptationEditorialSource(decodeSegment(adaptationEditorialSourceMatch[1]!),decodeSegment(adaptationEditorialSourceMatch[2]!),request.body);
      const adaptationWorkMatch=url.pathname.match(/^\/api\/v1\/projects\/([^/]+)\/adaptation\/strategy\/([^/]+)$/);
      if(adaptationWorkMatch&&request.method==="PATCH")return await this.updateAdaptationStrategy(decodeSegment(adaptationWorkMatch[1]!),decodeSegment(adaptationWorkMatch[2]!),request.body);
      const adaptationApproveMatch=url.pathname.match(/^\/api\/v1\/projects\/([^/]+)\/adaptation\/strategy\/([^/]+)\/approve$/);
      if(adaptationApproveMatch&&request.method==="POST")return await this.approveAdaptationStrategy(decodeSegment(adaptationApproveMatch[1]!),decodeSegment(adaptationApproveMatch[2]!));
      const adaptationPresetMatch=url.pathname.match(/^\/api\/v1\/projects\/([^/]+)\/adaptation\/strategy\/([^/]+)\/preset$/);
      if(adaptationPresetMatch&&request.method==="POST")return await this.applyAdaptationPreset(decodeSegment(adaptationPresetMatch[1]!),decodeSegment(adaptationPresetMatch[2]!),request.body);

      const episodesMatch = url.pathname.match(/^\/api\/v1\/projects\/([^/]+)\/episodes$/);
      if (episodesMatch && request.method === "GET") return await this.episodes(decodeSegment(episodesMatch[1]!));
      if (episodesMatch && request.method === "POST") return await this.createEpisode(decodeSegment(episodesMatch[1]!), request.body);
      const episodeMatch = url.pathname.match(/^\/api\/v1\/projects\/([^/]+)\/episodes\/([^/]+)$/);
      if (episodeMatch && request.method === "GET") return await this.episode(decodeSegment(episodeMatch[1]!), decodeSegment(episodeMatch[2]!));
      if (episodeMatch && request.method === "PATCH") return await this.patchEpisode(decodeSegment(episodeMatch[1]!), decodeSegment(episodeMatch[2]!), request.body);
      const episodeScenesMatch = url.pathname.match(/^\/api\/v1\/projects\/([^/]+)\/episodes\/([^/]+)\/scenes$/);
      if (episodeScenesMatch && request.method === "GET") return await this.scenes(decodeSegment(episodeScenesMatch[1]!), decodeSegment(episodeScenesMatch[2]!));
      if (episodeScenesMatch && request.method === "POST") return await this.createScene(decodeSegment(episodeScenesMatch[1]!), decodeSegment(episodeScenesMatch[2]!), request.body);
      const sceneMatch = url.pathname.match(/^\/api\/v1\/projects\/([^/]+)\/scenes\/([^/]+)$/);
      if (sceneMatch && request.method === "GET") return await this.scene(decodeSegment(sceneMatch[1]!), decodeSegment(sceneMatch[2]!));
      if (sceneMatch && request.method === "PATCH") return await this.patchScene(decodeSegment(sceneMatch[1]!), decodeSegment(sceneMatch[2]!), request.body);
      const sceneShotsMatch = url.pathname.match(/^\/api\/v1\/projects\/([^/]+)\/scenes\/([^/]+)\/shots$/);
      if (sceneShotsMatch && request.method === "GET") return await this.shots(decodeSegment(sceneShotsMatch[1]!), decodeSegment(sceneShotsMatch[2]!));
      if (sceneShotsMatch && request.method === "POST") return await this.createShot(decodeSegment(sceneShotsMatch[1]!), decodeSegment(sceneShotsMatch[2]!), request.body);
      const shotMatch = url.pathname.match(/^\/api\/v1\/projects\/([^/]+)\/shots\/([^/]+)$/);
      if (shotMatch && request.method === "GET") return await this.shot(decodeSegment(shotMatch[1]!), decodeSegment(shotMatch[2]!));
      if (shotMatch && request.method === "PATCH") return await this.patchShot(decodeSegment(shotMatch[1]!), decodeSegment(shotMatch[2]!), request.body);
      const rebuildMatch = url.pathname.match(/^\/api\/v1\/projects\/([^/]+)\/index\/rebuild$/);
      if (rebuildMatch && request.method === "POST") return await this.rebuildIndex(decodeSegment(rebuildMatch[1]!));

      return failure(404, "NOT_FOUND", "Route not found");
    } catch (error) {
      this.options.log?.("request.error");
      return mapError(error);
    }
  }

  async close(): Promise<void> {
    const openSessions = [...this.sessions.values()];
    await Promise.all(openSessions.map((session) => this.writingConcurrency.revokeSession(session.id)));
    this.sessions.clear();
    this.recoveredVisualsBySession.clear();
    this.sourceHashPathsBySession.clear();
    await Promise.all(openSessions.map((session) => session.project.close()));
  }

  private hasValidToken(header: string | string[] | undefined): boolean {
    if (typeof header !== "string") return false;
    const expected = Buffer.from(this.token);
    const actual = Buffer.from(header);
    return actual.length === expected.length && timingSafeEqual(actual, expected);
  }

  private getSession(id: string): RuntimeProjectSession {
    const session = this.sessions.get(id);
    if (!session) throw new ApiError(404, "SESSION_NOT_FOUND", "Project session not found");
    return session;
  }

  private async openSession(body: unknown): Promise<ApiResponse> {
    const parsed = z.object({ projectRoot: rootSchema, mode: modeSchema }).strict().safeParse(body);
    if (!parsed.success) return validationFailure(parsed.error);
    if (!isAbsolute(parsed.data.projectRoot)) return failure(400, "INVALID_PROJECT_ROOT", "projectRoot must be an absolute directory path");
    const root = resolve(parsed.data.projectRoot);
    if (parsed.data.mode === "READ_WRITE" && isProtectedReadOnlyRoot(root)) {
      return failure(403, "READ_ONLY", "This project is protected as READ_ONLY");
    }

    const project = await this.openProject(root, { mode: parsed.data.mode,...(this.options.narrativeReasoningProvider?{narrativeReasoningProvider:this.options.narrativeReasoningProvider}:{}) });
    const id = randomUUID();
    const projectIdentity = recentProjectId(project.snapshot.metadata.projectId, root);
    const session: RuntimeProjectSession = { id, root, openedAt: new Date().toISOString(), project, projectIdentity };
    this.sessions.set(id, session);
    try {
      await this.recentProjects.record({
        projectId: recentProjectId(project.snapshot.metadata.projectId, root),
        displayName: project.snapshot.metadata.name,
        projectRoot: root,
        lastOpenedAt: session.openedAt,
      });
    } catch { this.options.log?.("recent-projects.write-error"); }
    this.options.log?.("session.open");
    return success({ session_id: id, access_mode: session.project.mode, project_identity: projectIdentity, project: portableMetadata(session.project.snapshot) }, 201);
  }

  private async inspectProject(body: unknown): Promise<ApiResponse> {
    const parsed = z.object({ projectRoot: rootSchema }).strict().safeParse(body);
    if (!parsed.success) return validationFailure(parsed.error);
    if (!isAbsolute(parsed.data.projectRoot)) return failure(400, "INVALID_PROJECT_ROOT", "projectRoot must be an absolute directory path");
    const root = resolve(parsed.data.projectRoot);
    const kind = await detectProjectKind(root);
    if (kind === "UNSUPPORTED") return failure(422, "UNSUPPORTED_PROJECT", "This folder does not contain a supported Vertoria-native or legacy SDS project descriptor");
    const project = await this.openProject(root, { mode: "READ_ONLY" });
    try { return success({ project_kind: kind, project: portableMetadata(project.snapshot) }); }
    finally { await project.close(); }
  }

  private async createLegacyWorkingCopy(body: unknown): Promise<ApiResponse> {
    const parsed = z.object({ sourceRoot: rootSchema, destinationParent: rootSchema, folderName: z.string().min(1).max(240) }).strict().safeParse(body);
    if (!parsed.success) return validationFailure(parsed.error);
    if (!isAbsolute(parsed.data.sourceRoot) || !isAbsolute(parsed.data.destinationParent)) return failure(400, "INVALID_PROJECT_ROOT", "Source and destination must be absolute paths");
    const copied = await createNativeWorkingCopy(resolve(parsed.data.sourceRoot), resolve(parsed.data.destinationParent), parsed.data.folderName);
    const opened = await this.openSession({ projectRoot: copied.projectRoot, mode: "READ_WRITE" });
    if (opened.statusCode !== 201) return opened;
    const responseData = opened.body.data as Record<string, unknown>;
    return success({ ...responseData, created_copy: { project_id: copied.projectId, display_name: copied.displayName } }, 201);
  }

  private async listRecentProjects() {
    const recent = await this.recentProjects.list();
    return Promise.all(recent.map(async (item) => ({
      ...item,
      projectKind: item.availability === "AVAILABLE" ? await detectProjectKind(item.projectRoot) : "UNSUPPORTED" as const,
    })));
  }

  private async lastRecentProject() {
    const recent = await this.recentProjects.last();
    if (!recent) return null;
    return { ...recent, projectKind: recent.availability === "AVAILABLE" ? await detectProjectKind(recent.projectRoot) : "UNSUPPORTED" as const };
  }

  private async createNewProject(body: unknown): Promise<ApiResponse> {
    const parsed = createProjectSchema.safeParse(body);
    if (!parsed.success) return validationFailure(parsed.error);
    const created = await this.createProjectUseCase.execute(parsed.data);
    const opened = await this.openSession({ projectRoot: created.projectRoot, mode: "READ_WRITE" });
    if (opened.statusCode !== 201) return opened;
    const openedData = opened.body.data as Record<string, unknown>;
    return success({ ...openedData, created_project: { projectId: created.projectId, displayName: created.displayName, createdAt: created.createdAt } }, 201);
  }

  private async openRecentProject(projectId: string): Promise<ApiResponse> {
    const recent = (await this.recentProjects.list()).find((item) => item.projectId === projectId);
    if (!recent) return failure(404, "RECENT_PROJECT_NOT_FOUND", "Recent project was not found");
    if (recent.availability !== "AVAILABLE") return failure(404, "RECENT_PROJECT_MISSING", "This recent project is unavailable");
    return failure(400, "OPEN_MODE_REQUIRED", "Choose an access mode before opening a recent project");
  }

  private async closeSession(id: string): Promise<ApiResponse> {
    const session = this.getSession(id);
    this.sessions.delete(id);
    await this.writingConcurrency.revokeSession(id);
    this.recoveredVisualsBySession.delete(id);
    this.sourceHashPathsBySession.delete(id);
    await session.project.close();
    this.options.log?.("session.close");
    return success({ closed: true });
  }

  private async projectSummary(id: string): Promise<ApiResponse> {
    const session = this.getSession(id);
    const snapshot = session.project.snapshot;
    const [episodes, scenes, shots] = await Promise.all([
      session.project.production.listEpisodes(),
      (async () => {
        const result = [];
        for (const episode of await session.project.production.listEpisodes()) result.push(...await session.project.production.listScenes(episode.id));
        return result;
      })(),
      (async () => {
        const result = [];
        const episodeList = await session.project.production.listEpisodes();
        for (const episode of episodeList) {
          for (const scene of await session.project.production.listScenes(episode.id)) result.push(...await session.project.production.listShots(scene.id));
        }
        return result;
      })(),
    ]);
    return success({
      project_identity: recentProjectId(snapshot.metadata.projectId, session.root),
      metadata: { name: snapshot.metadata.name, format: snapshot.metadata.format, created_at: snapshot.metadata.createdAt },
      schema_version: snapshot.metadata.schemaVersion,
      access_mode: session.project.mode,
      counts: {
        active_canon: snapshot.canonChapters.filter((item) => item.activeCanon).length,
        working_drafts: snapshot.canonChapters.filter((item) => /WORKING_DRAFT/i.test(item.status)).length,
        assets: snapshot.assets.length,
        aliases: snapshot.aliases.length,
        voices: snapshot.voices.length,
        episodes: episodes.length,
        scenes: scenes.length,
        shots: shots.length,
      },
      warnings: snapshot.warnings.map(({ code, message }) => ({ code, message, severity: warningSeverity(code) })),
    });
  }

  private canon(id: string): ApiResponse {
    const snapshot = this.getSession(id).project.snapshot;
    return success({
      schema_version: snapshot.metadata.schemaVersion,
      active_canon_count: snapshot.canonChapters.filter((item) => item.activeCanon).length,
      working_draft_count: snapshot.canonChapters.filter((item) => /WORKING_DRAFT/i.test(item.status)).length,
      chapters: snapshot.canonChapters.map(({ chapterId, status, activeCanon, recordKind, path }) => ({ chapter_id: chapterId, status, active_canon: activeCanon, record_kind: recordKind, path })),
    });
  }

  private async canonContent(id: string, chapterId: string): Promise<ApiResponse> {
    const session = this.getSession(id);
    const chapter = session.project.snapshot.canonChapters.find((item) => item.chapterId === chapterId);
    if (!chapter) throw new ApiError(404, "ENTITY_NOT_FOUND", "Canon chapter not found");
    const extension = extname(chapter.path).toLowerCase();
    if (extension !== ".md" && extension !== ".txt") throw new ApiError(415, "UNSUPPORTED_MEDIA_TYPE", "Canon reader supports Markdown and plain text only");
    const content = await session.project.readText(chapter.path);
    const title = content.match(/^#\s+(.+)$/m)?.[1]?.trim() ?? chapter.chapterId;
    return success({ chapter_id: chapter.chapterId, title, status: chapter.status, content });
  }

  private assets(id: string): ApiResponse {
    return success(this.getSession(id).project.snapshot.assets);
  }

  private asset(id: string, assetIdOrAlias: string): ApiResponse {
    const snapshot = this.getSession(id).project.snapshot;
    const canonicalId = resolveAssetId(assetIdOrAlias, snapshot);
    if (canonicalId) {
      const asset = snapshot.assets.find((item) => item.assetId === canonicalId)!;
      const wasAlias = canonicalId !== assetIdOrAlias;
      return success(wasAlias ? { ...asset, resolved_from_alias: assetIdOrAlias } : asset);
    }
    const targets = new Set(snapshot.aliases.filter((item) => item.alias === assetIdOrAlias).map((item) => item.canonicalAssetId));
    if (targets.size > 1) throw new ApiError(409, "ALIAS_AMBIGUOUS", "Alias resolves to more than one asset");
    throw new ApiError(404, "ENTITY_NOT_FOUND", "Asset not found");
  }

  private async assetPreview(id: string, assetIdOrAlias: string): Promise<ApiResponse> {
    const session = this.getSession(id);
    const canonicalId = resolveAssetId(assetIdOrAlias, session.project.snapshot);
    if (!canonicalId) {
      const targets = new Set(session.project.snapshot.aliases.filter((item) => item.alias === assetIdOrAlias).map((item) => item.canonicalAssetId));
      if (targets.size > 1) throw new ApiError(409, "ALIAS_CONFLICT", "Alias resolves to different assets");
      throw new ApiError(404, "ENTITY_NOT_FOUND", "Asset not found");
    }
    const asset = session.project.snapshot.assets.find((item) => item.assetId === canonicalId)!;
    const registeredPath = asset.previewPath ?? asset.localPath ?? asset.referencePaths.find((path) => /\.(png|jpe?g|webp|gif)$/i.test(path));
    const matchingHashes = registeredPath ? Object.entries(asset.sourceHashes ?? {}).filter(([path]) => path === registeredPath || path.split(/[\\/]/).at(-1) === registeredPath.split("/").at(-1)).map(([, hash]) => hash) : [];
    const expectedHash = new Set(matchingHashes).size === 1 ? matchingHashes[0] : undefined;
    if (registeredPath) {
      try { return await readSafeMedia(session, registeredPath, "image", expectedHash); }
      catch (error) {
        if (!(error instanceof ApiError) || error.code !== "MEDIA_NOT_FOUND") throw error;
      }
    }
    // Historical originals are resolved by the existing migration inventory and archive map.
    const recovered = (await this.recoveredVisualsFor(session)).find((item) => item.assetId === canonicalId);
    if (recovered) return readSafeMedia(session, recovered.path as RelativeProjectPath, "image", recovered.sha256);
    // Recover moved/renamed originals by checksum inside the registered asset root.
    const registeredHashes = [...new Set(Object.values(asset.sourceHashes ?? {}).filter((hash) => /^[a-f0-9]{64}$/i.test(hash)).map((hash) => hash.toLowerCase()))];
    for (const hash of registeredHashes) {
      const candidates = (await this.sourceHashPathsFor(session)).get(hash) ?? [];
      if (candidates.length > 1) throw new ApiError(409, "MEDIA_HASH_AMBIGUOUS", "More than one registered-root file matches this asset checksum");
      if (candidates.length === 1) return readSafeMedia(session, candidates[0]!, "image", hash);
    }
    throw new ApiError(404, "MEDIA_NOT_FOUND", "No se encontrÃ³ un original registrado para este recurso");
  }

  private async recoveredVisuals(id: string): Promise<ApiResponse> {
    const session = this.getSession(id);
    const candidates = await this.recoveredVisualsFor(session);
    return success(candidates.map(({ assetId, displayName, type, status, path, sha256 }) => {
      const asset = session.project.snapshot.assets.find((item) => item.assetId === assetId);
      const sourceHashes = [...new Set(Object.values(asset?.sourceHashes ?? {}).filter((hash) => /^[a-f0-9]{64}$/i.test(hash)).map((hash) => hash.toLowerCase()))];
      const hashRelation = sourceHashes.includes(sha256) ? "MATCHES_REGISTERED_SOURCE" : sourceHashes.length ? "DIFFERS_FROM_REGISTERED_SOURCE" : "NO_REGISTERED_SOURCE_HASH";
      return { assetId, displayName, type, status, path, sha256, provenance: "MIGRATION_INVENTORY", hashRelation, available: true, aliases: asset?.aliases ?? [] };
    }));
  }

  private async recoveredVisualPreview(id: string, assetId: string): Promise<ApiResponse> {
    return this.assetPreview(id, assetId);
  }

  private recoveredVisualsFor(session: RuntimeProjectSession): Promise<RecoveredVisual[]> {
    const cached = this.recoveredVisualsBySession.get(session.id);
    if (cached) return cached;
    const pending = findRecoveredVisuals(session);
    this.recoveredVisualsBySession.set(session.id, pending);
    return pending;
  }

  private sourceHashPathsFor(session: RuntimeProjectSession): Promise<Map<string, RelativeProjectPath[]>> {
    const cached = this.sourceHashPathsBySession.get(session.id);
    if (cached) return cached;
    const pending = findRegisteredSourceHashPaths(session);
    this.sourceHashPathsBySession.set(session.id, pending);
    return pending;
  }

  private async videoShots(id: string): Promise<ApiResponse> {
    const session = this.getSession(id);
    return success(await (await this.videoGenerationService(session)).listShots());
  }

  private async videoJobs(id: string): Promise<ApiResponse> {
    const session = this.getSession(id);
    const service = await this.videoGenerationService(session);
    let jobs = await service.listJobs();
    if (this.evolinkKey()) {
      const evolinkService = await this.evolinkVideoService(session);
      const pending = jobs.filter((j) => j.executionKind === "REAL" && j.externalJobId && ["QUEUED", "RUNNING"].includes(j.status));
      if (pending.length) {
        jobs = await Promise.all(jobs.map(async (j) => {
          if (j.executionKind === "REAL" && j.externalJobId && ["QUEUED", "RUNNING"].includes(j.status)) {
            try {
              return await evolinkService.refresh(j);
            } catch {
              return j;
            }
          }
          return j;
        }));
      }
    }
    return success(jobs);
  }

  private async createVideoShot(id: string, body: unknown): Promise<ApiResponse> {
    const session = this.getSession(id);
    if (session.project.mode !== "READ_WRITE") throw new ApiError(403, "READ_ONLY", "El proyecto estÃ¡ abierto en modo solo lectura.");
    const parsed = videoShotCreateSchema.safeParse(body);
    if (!parsed.success) return validationFailure(parsed.error);
    const { adaptationLink: requestedLink, ...shotInput } = parsed.data;
    let adaptationLink: { projectId: string; workId: string; strategyId: string; workTitle: string; narrativeOrigin?: { editorialWorkId: string; nodeId: string; label: string } } | undefined;
    if (requestedLink) {
      const view = await session.project.adaptationStrategy.get(session.project.snapshot, requestedLink.workId);
      const strategy = view.strategy;
      if (!view.effectiveReady || !strategy || strategy.approvalStatus !== "APPROVED" || strategy.upstreamStatus !== "CURRENT" || strategy.strategyId !== requestedLink.strategyId) {
        throw new ApiError(409, "ADAPTATION_STRATEGY_NOT_CURRENT", "La estrategia no coincide con una versiÃ³n aprobada y vigente de esta obra; vuelve a AdaptaciÃ³n y revisa antes de vincular el shot.");
      }
      const work = view.availableWorks.find(item => item.workId === requestedLink.workId);
      if (!work) throw new ApiError(409, "ADAPTATION_WORK_NOT_FOUND", "La obra de origen ya no estÃ¡ disponible en la Biblia del proyecto.");
      adaptationLink = { projectId: strategy.projectId, workId: strategy.workId, strategyId: strategy.strategyId, workTitle: work.title?.trim() || "Obra sin tÃ­tulo confirmado" };
      if (requestedLink.narrativeOriginNodeId) {
        const documents = await new WritingDocumentStore(session.root).list();
        const sourceDocuments = await session.project.sources.list();
        const collection = await new WritingEditorialStore(session.root).read(new Set(documents.map(document => document.id)), new Set(sourceDocuments.map(source => source.sourceId)));
        const node = collection.nodes.find(item => item.id === requestedLink.narrativeOriginNodeId);
        const editorialWork = node && collection.works.find(item => item.id === node.workId);
        if (!node || !editorialWork) throw new ApiError(409, "NARRATIVE_ORIGIN_NOT_FOUND", "La unidad narrativa ya no pertenece a la colección editorial de este proyecto.");
        if (!strategy.editorialWorkId || strategy.editorialWorkId !== editorialWork.id) throw new ApiError(409, "NARRATIVE_ORIGIN_WORK_MISMATCH", "El origen narrativo debe pertenecer a la obra editorial vinculada en Adaptación.");
        const ancestors: string[] = [];
        const nodesById = new Map(collection.nodes.map(item => [item.id, item]));
        let cursorId: string | null = node.id;
        const visited = new Set<string>();
        while (cursorId && !visited.has(cursorId)) {
          visited.add(cursorId);
          const cursor = nodesById.get(cursorId);
          if (!cursor) break;
          ancestors.unshift(cursor.title);
          cursorId = cursor.parentId;
        }
        adaptationLink.narrativeOrigin = { editorialWorkId: editorialWork.id, nodeId: node.id, label: `${editorialWork.title} / ${ancestors.join(" / ")}`.slice(0, 500) };
      }
    }
    const shot = await (await this.videoGenerationService(session)).createShot({ ...shotInput, ...(adaptationLink ? { adaptationLink } : {}) });
    return success(shot, 201);
  }

  private async simulateVideoGeneration(id: string, shotId: string): Promise<ApiResponse> {
    const session = this.getSession(id);
    return success(await (await this.videoGenerationService(session)).simulateGeneration(shotId), 201);
  }

  private async videoJob(id: string, jobId: string): Promise<ApiResponse> {
    const session = this.getSession(id);
    const job = await (await this.videoGenerationService(session)).getJob(jobId);
    if (job.executionKind === "REAL" && job.externalJobId && ["QUEUED", "RUNNING", "COMPLETED_PENDING_IMPORT"].includes(job.status) && this.evolinkKey()) {
      return success(await (await this.evolinkVideoService(session)).refresh(job));
    }
    return success(job);
  }

  private async retryImportVideoJob(id: string, jobId: string, body: unknown): Promise<ApiResponse> {
    const session = this.getSession(id);
    if (session.project.mode !== "READ_WRITE") throw new ApiError(403, "READ_ONLY", "El proyecto estÃ¡ abierto en modo solo lectura.");
    const payload = body && typeof body === "object" ? body as Record<string, unknown> : {};
    let manualBytes: Uint8Array | undefined;
    if (typeof payload.manualBase64 === "string" && payload.manualBase64.trim()) {
      manualBytes = new Uint8Array(Buffer.from(payload.manualBase64, "base64"));
    }
    const service = await this.evolinkVideoService(session);
    const job = await service.retryImport(jobId, manualBytes);
    return success(job);
  }

  private async estimateVideo(id: string, body: unknown): Promise<ApiResponse> {
    const parsed = videoEstimateSchema.safeParse(body);
    if (!parsed.success) return validationFailure(parsed.error);
    const session = this.getSession(id);
    const model = getEvoLinkVideoModel(parsed.data.modelId);
    if (!model) throw new EvoLinkProviderError("VIDEO_MODEL_UNAVAILABLE", 404, "El modelo no estÃ¡ disponible en el catÃ¡logo verificado de Vertoria.");
    validateVideoParameters(model, parsed.data.parameters);
    const service = await this.evolinkVideoService(session);
    const result = await service.estimate(parsed.data.shotId, model.id, parsed.data.parameters, parsed.data.referenceAssetIds, parsed.data.referenceFiles as ReferenceFileChoice[]);
    const inputHash = videoEstimateHash(id, parsed.data);
    const quoteKey = createHash("sha256").update(`${inputHash}:${result.estimate.estimateId}`).digest("hex");
    const expiresAt = Math.min(Date.now() + 5 * 60_000, Date.parse(result.estimate.freshUntil));
    this.videoQuotes.set(quoteKey, { sessionId: id, inputHash, expiresAt, estimate: result.estimate });
    return success({ ...result, estimate: { ...result.estimate, estimateId: quoteKey, expiresInSeconds: Math.max(0, Math.floor((expiresAt - Date.now()) / 1000)) } });
  }

  private async preflightVideo(id: string, body: unknown): Promise<ApiResponse> {
    const parsed = videoPreflightSchema.safeParse(body);
    if (!parsed.success) return validationFailure(parsed.error);
    const session = this.getSession(id);
    const model = getEvoLinkVideoModel(parsed.data.modelId);
    if (!model) throw new EvoLinkProviderError("VIDEO_MODEL_UNAVAILABLE", 404, "El modelo no estÃ¡ disponible en el catÃ¡logo verificado de Vertoria.");
    validateVideoParameters(model, parsed.data.parameters);
    const result = await (await this.evolinkVideoService(session)).estimateDraft(parsed.data.prompt, model.id, parsed.data.parameters, parsed.data.referenceAssetIds, parsed.data.referenceFiles as ReferenceFileChoice[]);
    // Deliberately omit estimateId: unlike V2 quotes, this preflight cannot authorize submission.
    const { estimateId: _estimateId, ...estimate } = result.estimate;
    return success({ estimate, referenceKinds: result.referenceKinds });
  }

  private async generateRealVideo(id: string, body: unknown): Promise<ApiResponse> {
    const parsed = videoSubmitSchema.safeParse(body);
    if (!parsed.success) return validationFailure(parsed.error);
    const session = this.getSession(id);
    if (session.project.mode !== "READ_WRITE") throw new ApiError(403, "READ_ONLY", "El proyecto estÃ¡ abierto en modo solo lectura.");
    const model = getEvoLinkVideoModel(parsed.data.modelId);
    if (!model) throw new EvoLinkProviderError("VIDEO_MODEL_UNAVAILABLE", 404, "El modelo no estÃ¡ disponible en el catÃ¡logo verificado de Vertoria.");
    validateVideoParameters(model, parsed.data.parameters);
    const inputHash = videoEstimateHash(id, parsed.data);
    const quote = this.videoQuotes.get(parsed.data.estimateId);
    if (!quote || quote.sessionId !== id || quote.expiresAt < Date.now() || quote.inputHash !== inputHash) {
      throw new ApiError(409, "VIDEO_ESTIMATE_EXPIRED", "La estimaciÃ³n no coincide con estos parÃ¡metros o venciÃ³. Solicita una estimaciÃ³n nueva.");
    }
    this.videoQuotes.delete(parsed.data.estimateId);
    const service = await this.evolinkVideoService(session);
    return success(await service.submit(parsed.data.shotId, model.id, parsed.data.parameters, parsed.data.referenceAssetIds, quote.estimate, parsed.data.referenceFiles as ReferenceFileChoice[]), 201);
  }

  private async videoJobResult(id: string, jobId: string): Promise<ApiResponse> {
    const session = this.getSession(id);
    const service = await this.videoGenerationService(session);
    const job = await service.getJob(jobId);
    const bytes = await service.readResult(job);
    return { statusCode: 200, body: {}, bytes, contentType: "video/mp4" };
  }

  private async videoGenerationService(session: RuntimeProjectSession): Promise<VideoGenerationService> {
    let fixture: Uint8Array;
    try { fixture = await readFile(this.videoFixturePath); }
    catch { throw new ApiError(503, "VIDEO_SIMULATION_UNAVAILABLE", "No estÃ¡ disponible el fixture MP4 local de simulaciÃ³n."); }
    try {
      return new VideoGenerationService(session.project.mode, new LocalProjectStorage(session.root), session.project.snapshot, new LocalFixtureVideoProvider(fixture));
    } catch {
      throw new ApiError(503, "VIDEO_SIMULATION_UNAVAILABLE", "El fixture MP4 local no es vÃ¡lido para la simulaciÃ³n.");
    }
  }

  private async evolinkVideoService(session: RuntimeProjectSession): Promise<EvoLinkVideoGeneration> {
    const apiKey = this.evolinkKey();
    return new EvoLinkVideoGeneration(session.project.mode, new LocalProjectStorage(session.root), session.project.snapshot,
      new EvoLinkVideoProvider({ ...(apiKey ? { apiKey } : {}), ...(this.options.evolinkFetcher ? { fetcher: this.options.evolinkFetcher } : {}) }),
      async (assetId, relativePath, sha256) => (await this.recoveredVisualsFor(session)).some((item) => item.assetId === assetId && item.path === relativePath && item.sha256 === sha256));
  }
  private evolinkKey(): string | undefined { return this.options.evolinkApiKey ?? process.env.EVOLINK_API_KEY; }

  private voices(id: string): ApiResponse { return success(this.getSession(id).project.snapshot.voices); }

  private async sources(id: string): Promise<ApiResponse> {
    const session = this.getSession(id);
    return success(await session.project.sources.list());
  }

  private async previewExistingNarrativeSources(id: string): Promise<ApiResponse> {
    const session = this.getSession(id).project;
    if (session.snapshot.metadata.projectKind !== "NATIVE_VERTORIA") return success({ available: false, detected: 0, alreadyRegistered: 0, toAdopt: 0 });
    const preview = await session.existingNarrativeSources.preview(legacyChapterSourceReferences(session.snapshot));
    return success({ available: true, ...preview });
  }

  private async adoptExistingNarrativeSources(id: string): Promise<ApiResponse> {
    const session = this.getSession(id).project;
    if (session.mode !== "READ_WRITE") throw new ApiError(403, "READ_ONLY", "Project session is READ_ONLY");
    if (session.snapshot.metadata.projectKind !== "NATIVE_VERTORIA") throw new ApiError(409, "PROJECT_KIND_UNSUPPORTED", "Existing legacy chapters can only be registered in a native Vertoria project.");
    return success(await session.existingNarrativeSources.execute(legacyChapterSourceReferences(session.snapshot), session.mode));
  }

  private async importSource(id: string, body: unknown): Promise<ApiResponse> {
    const session = this.getSession(id);
    if (session.project.mode !== "READ_WRITE") throw new ApiError(403, "READ_ONLY", "Project session is READ_ONLY");
    const parsed = sourceImportSchema.safeParse(body);
    if (!parsed.success) return validationFailure(parsed.error);
    const imported = await session.project.sources.importLocal(parsed.data.sourcePath);
    return success(imported, imported.status === "IMPORTED" ? 201 : 200);
  }

  private async sourcePreview(id: string, sourceId: string): Promise<ApiResponse> {
    return success(await this.getSession(id).project.sources.preview(sourceId));
  }

  private async normalizedSource(id: string, sourceId: string): Promise<ApiResponse> {
    return success(await this.getSession(id).project.sources.normalizedPreview(sourceId));
  }

  private async normalizeSource(id: string, sourceId: string): Promise<ApiResponse> {
    const session = this.getSession(id);
    if (session.project.mode !== "READ_WRITE") throw new ApiError(403, "READ_ONLY", "Project session is READ_ONLY");
    return success(await session.project.sources.normalize(sourceId));
  }

  private async projectDiscovery(id: string): Promise<ApiResponse> {
    const session=this.getSession(id);
    return success(await session.project.discovery.get(session.project.snapshot));
  }
  private async linkExistingSourceWork(id: string, body: unknown): Promise<ApiResponse> {
    const session = this.getSession(id);
    if (session.project.mode !== "READ_WRITE") throw new ApiError(403, "READ_ONLY", "Project session is READ_ONLY");
    const parsed = z.object({ sourceWorkId: z.string().regex(/^WORKR_[a-f0-9]{32}$/), targetEditorialWorkId: z.uuid().optional() }).strict().safeParse(body);
    if (!parsed.success) return validationFailure(parsed.error);
    const discovery = await session.project.discovery.get(session.project.snapshot);
    if (discovery.status === "STALE") throw new ApiError(409, "DISCOVERY_STALE", "El análisis de capítulos cambió; actualiza Descubrimiento antes de vincularlos.");
    const sourceWork = discovery.discovery?.reviewedWorks?.find((work) => work.workId === parsed.data.sourceWorkId && work.reviewStatus === "USER_CONFIRMED");
    if (!sourceWork) throw new ApiError(404, "SOURCE_WORK_NOT_FOUND", "La obra confirmada de Descubrimiento ya no está disponible.");
    if (sourceWork.title.length > 160) throw new ApiError(409, "SOURCE_WORK_TITLE_TOO_LONG", "El título de la obra supera el límite de la colección editorial; no se modificó ni truncó.");
    const sources = await session.project.sources.list();
    const byId = new Map(sources.map((source) => [source.sourceId, source]));
    const unavailableChapters: { sourceId: string; label: string; reason: string }[] = [];
    const chapters = sourceWork.sourceIds.flatMap((sourceId) => {
      const source = byId.get(sourceId);
      const label = source?.provenance?.kind === "LEGACY_CANON_CHAPTER" ? source.provenance.legacyChapterId : source?.displayName ?? sourceId;
      if (!source) { unavailableChapters.push({ sourceId, label, reason: "SourceDocument no registrado" }); return []; }
      if (source.normalization?.status !== "READY") { unavailableChapters.push({ sourceId, label, reason: "normalizacion no lista" }); return []; }
      if (source.provenance?.kind === "LEGACY_CANON_CHAPTER" && source.provenance.recordKind !== "chapter") {
        unavailableChapters.push({ sourceId, label, reason: `registro ${source.provenance.recordKind ?? "desconocido"}; no es unidad de capitulo` });
        return [];
      }
      return [source];
    });
    if (!chapters.length) throw new ApiError(409, "SOURCE_CHAPTER_UNAVAILABLE", "No hay capitulos registrados y normalizados elegibles para vincular.");
    const documents = await new WritingDocumentStore(session.root).list();
    const result = await new WritingEditorialStore(session.root).linkSourceWork({
      sourceWorkId: sourceWork.workId,
      title: sourceWork.title,
      chapters: chapters.map((source) => ({ sourceDocumentId: source!.sourceId, title: source!.provenance?.kind === "LEGACY_CANON_CHAPTER" ? source!.provenance.legacyChapterId : source!.displayName })),
    }, new Set(documents.map((document) => document.id)), new Set(sources.map((source) => source.sourceId)), parsed.data.targetEditorialWorkId);
    return success({ ...result.collection, sourceLinkSummary: { targetEditorialWorkId: result.targetEditorialWorkId, linkedChapterCount: result.linkedChapterCount, alreadyLinkedChapterCount: result.alreadyLinkedChapterCount, excludedChapterCount: unavailableChapters.length, excludedChapters: unavailableChapters } });
  }
  private async runProjectDiscovery(id: string): Promise<ApiResponse> {
    const session=this.getSession(id);
    if(session.project.mode!=="READ_WRITE") throw new ApiError(403,"READ_ONLY","Project session is READ_ONLY");
    return success(await session.project.discovery.run(session.project.snapshot));
  }
  private async reviewDiscovery(id:string,candidateId:string,body:unknown):Promise<ApiResponse> {
    const session=this.getSession(id);
    if(session.project.mode!=="READ_WRITE") throw new ApiError(403,"READ_ONLY","Project session is READ_ONLY");
    const parsed=z.object({decision:z.enum(["ACCEPTED","REJECTED"])}).strict().safeParse(body);
    if(!parsed.success)return validationFailure(parsed.error);
    return success(await session.project.discovery.review(candidateId,parsed.data.decision));
  }
  private async confirmDiscoveryWork(id:string,body:unknown):Promise<ApiResponse>{const session=this.getSession(id);if(session.project.mode!=="READ_WRITE")throw new ApiError(403,"READ_ONLY","Project session is READ_ONLY");const parsed=z.object({title:z.string().trim().min(1).max(300),titleCandidateId:z.string().optional(),sourceIds:z.array(z.string()).min(1),divisionCandidateIds:z.array(z.string())}).strict().safeParse(body);if(!parsed.success)return validationFailure(parsed.error);const input={title:parsed.data.title,sourceIds:parsed.data.sourceIds,divisionCandidateIds:parsed.data.divisionCandidateIds,...(parsed.data.titleCandidateId?{titleCandidateId:parsed.data.titleCandidateId}:{})};return success(await session.project.discovery.confirmWork(input));}
  private async entityExtraction(id:string):Promise<ApiResponse>{const session=this.getSession(id);return success(await session.project.entities.get(session.project.snapshot));}
  private async extractEntities(id:string):Promise<ApiResponse>{const session=this.getSession(id);if(session.project.mode!=="READ_WRITE")throw new ApiError(403,"READ_ONLY","Project session is READ_ONLY");await session.project.entities.extract(session.project.snapshot);return success(await session.project.entities.get(session.project.snapshot));}
  private async reviewEntityCandidate(id:string,candidateId:string,body:unknown):Promise<ApiResponse>{const session=this.getSession(id);if(session.project.mode!=="READ_WRITE")throw new ApiError(403,"READ_ONLY","Project session is READ_ONLY");const parsed=entityReviewSchema.safeParse(body);if(!parsed.success)return validationFailure(parsed.error);const {decision,type,displayName}=parsed.data;await session.project.entities.review(candidateId,decision,{...(type?{type}:{}),...(displayName?{displayName}:{})});return success(await session.project.entities.get(session.project.snapshot));}
  private async correctEntityCandidate(id:string,candidateId:string,body:unknown):Promise<ApiResponse>{const session=this.getSession(id);if(session.project.mode!=="READ_WRITE")throw new ApiError(403,"READ_ONLY","Project session is READ_ONLY");const parsed=entityCorrectionSchema.safeParse(body);if(!parsed.success)return validationFailure(parsed.error);const patch:{type?:NarrativeEntityType;displayName?:string}={};if(parsed.data.type)patch.type=parsed.data.type;if(parsed.data.displayName)patch.displayName=parsed.data.displayName;await session.project.entities.correct(candidateId,patch);return success(await session.project.entities.get(session.project.snapshot));}
  private async resolveSameEntity(id:string,candidateId:string,body:unknown):Promise<ApiResponse>{const session=this.getSession(id);if(session.project.mode!=="READ_WRITE")throw new ApiError(403,"READ_ONLY","Project session is READ_ONLY");const parsed=z.object({targetEntityId:z.string().uuid(),displayName:z.string().trim().min(1).max(200).optional()}).strict().safeParse(body);if(!parsed.success)return validationFailure(parsed.error);await session.project.entities.resolveSameEntity(candidateId,parsed.data.targetEntityId,parsed.data.displayName);return success(await session.project.entities.get(session.project.snapshot));}
  private async assignEntityMention(id:string,candidateId:string,mentionId:string,body:unknown):Promise<ApiResponse>{const session=this.getSession(id);if(session.project.mode!=="READ_WRITE")throw new ApiError(403,"READ_ONLY","Project session is READ_ONLY");const parsed=z.object({disposition:z.enum(["ASSIGNED_TO_ENTITY","NOT_ENTITY_USE","UNRESOLVED"])}).strict().safeParse(body);if(!parsed.success)return validationFailure(parsed.error);await session.project.entities.setMentionDisposition(candidateId,mentionId,parsed.data.disposition);return success(await session.project.entities.get(session.project.snapshot));}
  private async updateConfirmedEntity(id:string,entityId:string,body:unknown):Promise<ApiResponse>{const session=this.getSession(id);if(session.project.mode!=="READ_WRITE")throw new ApiError(403,"READ_ONLY","Project session is READ_ONLY");const parsed=z.object({displayName:z.string().trim().min(1).max(200).optional(),type:NarrativeEntityTypeSchema.optional(),surfaceForms:z.array(z.string().trim().min(1).max(200)).optional()}).strict().refine(value=>Object.keys(value).length>0).safeParse(body);if(!parsed.success)return validationFailure(parsed.error);const patch:{displayName?:string;type?:NarrativeEntityType;surfaceForms?:string[]}={};if(parsed.data.displayName)patch.displayName=parsed.data.displayName;if(parsed.data.type)patch.type=parsed.data.type;if(parsed.data.surfaceForms)patch.surfaceForms=parsed.data.surfaceForms;await session.project.entities.updateConfirmedEntity(entityId,patch);return success(await session.project.entities.get(session.project.snapshot));}
  private async reviewEntityAlias(id:string,aliasCandidateId:string,body:unknown):Promise<ApiResponse>{const session=this.getSession(id);if(session.project.mode!=="READ_WRITE")throw new ApiError(403,"READ_ONLY","Project session is READ_ONLY");const parsed=entityReviewSchema.safeParse(body);if(!parsed.success)return validationFailure(parsed.error);await session.project.entities.reviewAlias(aliasCandidateId,parsed.data.decision);return success(await session.project.entities.get(session.project.snapshot));}
  private async listNarrativeIdentities(id:string,query?:string):Promise<ApiResponse>{const service=this.getSession(id).project.narrativeIdentities;const identities=await service.listIdentities(query);return success(identities.map(identity=>identityResponseSchema.parse({...identity,revisionTag:service.revisionTokenFor(identity)})));}
  private async getNarrativeIdentity(id:string,identityId:string):Promise<ApiResponse>{const service=this.getSession(id).project.narrativeIdentities;const identity=await service.getIdentity(identityId);return success(identityResponseSchema.parse({...identity,revisionTag:await service.getIdentityRevisionToken(identity.identityId)}));}
  private async createNarrativeIdentity(id:string,body:unknown):Promise<ApiResponse>{const session=this.getSession(id);if(session.project.mode!=="READ_WRITE")throw new ApiError(403,"READ_ONLY","Project session is READ_ONLY");const parsed=identityCreateSchema.safeParse(body);if(!parsed.success)return validationFailure(parsed.error);const {idempotencyKey,...input}=parsed.data;const identity=await session.project.narrativeIdentities.createManualIdentity(input as IdentityInput,idempotencyKey);return success(identityResponseSchema.parse({...identity,revisionTag:String(identity.revision)}),201);}
  private async patchNarrativeIdentity(id:string,identityId:string,body:unknown):Promise<ApiResponse>{const session=this.getSession(id);if(session.project.mode!=="READ_WRITE")throw new ApiError(403,"READ_ONLY","Project session is READ_ONLY");const parsed=identityPatchSchema.safeParse(body);if(!parsed.success)return validationFailure(parsed.error);const identity=await session.project.narrativeIdentities.updateIdentity(identityId,parsed.data.expectedRevision,parsed.data.patch as Partial<IdentityInput>);return success(identityResponseSchema.parse({...identity,revisionTag:await session.project.narrativeIdentities.getIdentityRevisionToken(identity.identityId)}));}
  private async listNarrativeRelationshipTypes(id:string):Promise<ApiResponse>{return success((await this.getSession(id).project.narrativeIdentities.listRelationshipTypes()).map(item=>RelationshipTypeDefinitionSchema.parse(item)));}
  private async getNarrativeRelationshipType(id:string,typeId:string):Promise<ApiResponse>{return success(RelationshipTypeDefinitionSchema.parse(await this.getSession(id).project.narrativeIdentities.getRelationshipType(typeId)));}
  private async createNarrativeRelationshipType(id:string,body:unknown):Promise<ApiResponse>{const session=this.getSession(id);if(session.project.mode!=="READ_WRITE")throw new ApiError(403,"READ_ONLY","Project session is READ_ONLY");const parsed=RelationshipTypeInputSchema.safeParse(body);if(!parsed.success)return validationFailure(parsed.error);return success(RelationshipTypeDefinitionSchema.parse(await session.project.narrativeIdentities.createRelationshipType(parsed.data as RelationshipTypeInput)),201);}
  private async patchNarrativeRelationshipType(id:string,typeId:string,body:unknown):Promise<ApiResponse>{const session=this.getSession(id);if(session.project.mode!=="READ_WRITE")throw new ApiError(403,"READ_ONLY","Project session is READ_ONLY");const parsed=relationshipTypePatchSchema.safeParse(body);if(!parsed.success)return validationFailure(parsed.error);return success(RelationshipTypeDefinitionSchema.parse(await session.project.narrativeIdentities.updateRelationshipType(typeId,parsed.data.expectedRevision,parsed.data.patch as Partial<RelationshipTypeInput>)));}
  private async archiveNarrativeRelationshipType(id:string,typeId:string,body:unknown):Promise<ApiResponse>{const session=this.getSession(id);if(session.project.mode!=="READ_WRITE")throw new ApiError(403,"READ_ONLY","Project session is READ_ONLY");const parsed=z.object({expectedRevision:z.number().int().positive()}).strict().safeParse(body);if(!parsed.success)return validationFailure(parsed.error);return success(RelationshipTypeDefinitionSchema.parse(await session.project.narrativeIdentities.archiveRelationshipType(typeId,parsed.data.expectedRevision)));}
  private async createNarrativeRelationship(id:string,body:unknown):Promise<ApiResponse>{const session=this.getSession(id);if(session.project.mode!=="READ_WRITE")throw new ApiError(403,"READ_ONLY","Project session is READ_ONLY");const parsed=relationshipCreateSchema.safeParse(body);if(!parsed.success)return validationFailure(parsed.error);return success(NarrativeRelationshipSchema.parse(await session.project.narrativeIdentities.createRelationship(parsed.data as RelationshipInput)),201);}
  private async listNarrativeRelationships(id:string,identityId:string):Promise<ApiResponse>{return success((await this.getSession(id).project.narrativeIdentities.listRelationships(identityId)).map(item=>{const parsed=NarrativeRelationshipSchema.parse(item);const{history,...summary}=parsed;return summary;}));}
  private async getNarrativeRelationship(id:string,relationshipId:string):Promise<ApiResponse>{return success(NarrativeRelationshipSchema.parse(await this.getSession(id).project.narrativeIdentities.getRelationship(relationshipId)));}
  private async patchNarrativeRelationship(id:string,relationshipId:string,body:unknown):Promise<ApiResponse>{const session=this.getSession(id);if(session.project.mode!=="READ_WRITE")throw new ApiError(403,"READ_ONLY","Project session is READ_ONLY");const parsed=relationshipPatchSchema.safeParse(body);if(!parsed.success)return validationFailure(parsed.error);return success(NarrativeRelationshipSchema.parse(await session.project.narrativeIdentities.updateRelationship(relationshipId,parsed.data.expectedRevision,parsed.data.patch as Partial<RelationshipInput>)));}
  private async narrativeFacts(id:string):Promise<ApiResponse>{const session=this.getSession(id);return success(await session.project.narrativeCanon.get(session.project.snapshot));}
  private async listNarrativeTimeline(id:string):Promise<ApiResponse>{return success(await this.getSession(id).project.narrativeTimeline.list());}
  private async validateTimelineIdentities(session:RuntimeProjectSession, value:{eventIdentityId?:string|undefined;participantIdentityIds:string[];placeIdentityIds:string[]}){const ids=new Set([value.eventIdentityId,...value.participantIdentityIds,...value.placeIdentityIds].filter((id):id is string=>Boolean(id)));if(!ids.size)return;const known=new Set((await session.project.narrativeIdentities.listIdentities()).map(identity=>identity.identityId));const missing=[...ids].filter(id=>!known.has(id));if(missing.length)throw new NarrativeIdentityError("IDENTITY_NOT_FOUND",`La identidad ${missing[0]} no existe en este proyecto.`);}
  private async createNarrativeTimelineEntry(id:string,body:unknown):Promise<ApiResponse>{const session=this.getSession(id);if(session.project.mode!=="READ_WRITE")throw new ApiError(403,"READ_ONLY","Project session is READ_ONLY");const parsed=NarrativeTimelineInputSchema.safeParse(body);if(!parsed.success)return validationFailure(parsed.error);await this.validateTimelineIdentities(session,parsed.data);return success(await session.project.narrativeTimeline.create(parsed.data),201);}
  private async updateNarrativeTimelineEntry(id:string,eventId:string,body:unknown):Promise<ApiResponse>{const session=this.getSession(id);if(session.project.mode!=="READ_WRITE")throw new ApiError(403,"READ_ONLY","Project session is READ_ONLY");const patchSchema=z.object({expectedRevision:z.number().int().positive(),patch:NarrativeTimelinePatchSchema}).strict();const parsed=patchSchema.safeParse(body);if(!parsed.success)return validationFailure(parsed.error);await this.validateTimelineIdentities(session,{eventIdentityId:parsed.data.patch.eventIdentityId,participantIdentityIds:parsed.data.patch.participantIdentityIds??[],placeIdentityIds:parsed.data.patch.placeIdentityIds??[]});const patch=Object.fromEntries(Object.entries(parsed.data.patch).filter(([,value])=>value!==undefined)) as Parameters<typeof session.project.narrativeTimeline.update>[2];return success(await session.project.narrativeTimeline.update(eventId,parsed.data.expectedRevision,patch));}
  private async aiNarrativeFactsPreview(id:string):Promise<ApiResponse>{const session=this.getSession(id);return success(await session.project.narrativeCanon.aiPreview(session.project.snapshot));}
  private async proposeNarrativeFactsWithAi(id:string,body:unknown):Promise<ApiResponse>{const session=this.getSession(id);if(session.project.mode!=="READ_WRITE")throw new ApiError(403,"READ_ONLY","Project session is READ_ONLY");const parsed=z.object({confirmed:z.literal(true),contextUnitIds:z.array(z.string().min(1)).min(1).max(10).optional(),startNewRun:z.boolean().optional()}).strict().safeParse(body);if(!parsed.success)return validationFailure(parsed.error);await session.project.narrativeCanon.proposeFactsWithAi(session.project.snapshot,parsed.data.confirmed,parsed.data.contextUnitIds,parsed.data.startNewRun);return success(await session.project.narrativeCanon.get(session.project.snapshot));}
  private async extractNarrativeFacts(id:string):Promise<ApiResponse>{const session=this.getSession(id);if(session.project.mode!=="READ_WRITE")throw new ApiError(403,"READ_ONLY","Project session is READ_ONLY");await session.project.narrativeCanon.extract(session.project.snapshot);return success(await session.project.narrativeCanon.get(session.project.snapshot));}
  private async reviewNarrativeFact(id:string,candidateId:string,body:unknown):Promise<ApiResponse>{const session=this.getSession(id);if(session.project.mode!=="READ_WRITE")throw new ApiError(403,"READ_ONLY","Project session is READ_ONLY");const parsed=factReviewSchema.safeParse(body);if(!parsed.success)return validationFailure(parsed.error);await session.project.narrativeCanon.review(candidateId,parsed.data.action);return success(await session.project.narrativeCanon.get(session.project.snapshot));}
  private async createManualNarrativeFact(id:string,body:unknown):Promise<ApiResponse>{const session=this.getSession(id);if(session.project.mode!=="READ_WRITE")throw new ApiError(403,"READ_ONLY","Project session is READ_ONLY");const parsed=manualFactSchema.safeParse(body);if(!parsed.success)return validationFailure(parsed.error);const value=parsed.data;await session.project.narrativeCanon.createManualFact({subjectEntityId:value.subjectEntityId,predicate:value.predicate,value:value.value,...(value.customPredicate!==undefined?{customPredicate:value.customPredicate}:{}),...(value.evidenceId!==undefined?{evidenceId:value.evidenceId}:{}),...(value.note!==undefined?{note:value.note}:{})});return success(await session.project.narrativeCanon.get(session.project.snapshot));}
  private async resolveNarrativeConflict(id:string,conflictId:string,body:unknown):Promise<ApiResponse>{const session=this.getSession(id);if(session.project.mode!=="READ_WRITE")throw new ApiError(403,"READ_ONLY","Project session is READ_ONLY");const parsed=conflictResolutionSchema.safeParse(body);if(!parsed.success)return validationFailure(parsed.error);const value=parsed.data;await session.project.narrativeCanon.resolveConflict(conflictId,{kind:value.kind,...(value.selectedFactCandidateId!==undefined?{selectedFactCandidateId:value.selectedFactCandidateId}:{}),...(value.rationale!==undefined?{rationale:value.rationale}:{})});return success(await session.project.narrativeCanon.get(session.project.snapshot));}
  private async projectBible(id:string):Promise<ApiResponse>{const session=this.getSession(id);return success(await session.project.projectBible.get(session.project.snapshot));}
  private async buildProjectBible(id:string):Promise<ApiResponse>{const session=this.getSession(id);return success(await session.project.projectBible.build(session.project.snapshot,session.project.mode));}
  private async createBibleNote(id:string,body:unknown):Promise<ApiResponse>{const session=this.getSession(id);const parsed=bibleNoteSchema.safeParse(body);if(!parsed.success)return validationFailure(parsed.error);if(parsed.data.sectionTitle!==undefined){if(session.project.mode!=="READ_WRITE")throw new ApiError(403,"READ_ONLY","Project session is READ_ONLY");await session.project.narrativeIdentities.getIdentity(parsed.data.entityId!);}const noteInput={scope:parsed.data.scope,text:parsed.data.text,...(parsed.data.workId!==undefined?{workId:parsed.data.workId}:{}),...(parsed.data.entityId!==undefined?{entityId:parsed.data.entityId}:{}),...(parsed.data.sectionTitle!==undefined?{sectionTitle:parsed.data.sectionTitle}:{}),...(parsed.data.sectionOrder!==undefined?{sectionOrder:parsed.data.sectionOrder}:{})};return success(await session.project.projectBible.createNote(session.project.mode,noteInput),201);}
  private async updateBibleNote(id:string,noteId:string,body:unknown):Promise<ApiResponse>{const session=this.getSession(id);const parsed=bibleNotePatchSchema.safeParse(body);if(!parsed.success)return validationFailure(parsed.error);const value=parsed.data;if(value.title!==undefined||value.order!==undefined||value.expectedRevision!==undefined){if(value.expectedRevision===undefined)throw new ApiError(400,"REVISION_REQUIRED","La secciÃ³n requiere su revisiÃ³n actual para guardarse.");return success(await session.project.projectBible.updateEditorialSection(session.project.mode,noteId,value.expectedRevision,{...(value.title!==undefined?{title:value.title}:{}),...(value.order!==undefined?{order:value.order}:{}),...(value.text!==undefined?{text:value.text}:{})}));}if(value.text===undefined)throw new ApiError(400,"NOTE_TEXT_REQUIRED","El contenido de la nota es obligatorio.");return success(await session.project.projectBible.updateNote(session.project.mode,noteId,value.text));}
  private async reorderBibleSections(id:string,body:unknown):Promise<ApiResponse>{const session=this.getSession(id);if(session.project.mode!=="READ_WRITE")throw new ApiError(403,"READ_ONLY","Project session is READ_ONLY");const parsed=bibleSectionReorderSchema.safeParse(body);if(!parsed.success)return validationFailure(parsed.error);await session.project.narrativeIdentities.getIdentity(parsed.data.entityId);return success(await session.project.projectBible.reorderEditorialSections(session.project.mode,parsed.data.entityId,parsed.data.orderedNoteIds,parsed.data.expectedRevisions));}
  private async deleteBibleNote(id:string,noteId:string):Promise<ApiResponse>{const session=this.getSession(id);await session.project.projectBible.deleteNote(session.project.mode,noteId);return success({deleted:true});}
  private async getAdaptationStrategy(id:string,workId:string):Promise<ApiResponse>{const session=this.getSession(id);return success(await session.project.adaptationStrategy.get(session.project.snapshot,workId));}
  private async createAdaptationStrategy(id:string,body:unknown):Promise<ApiResponse>{const session=this.getSession(id);const parsed=adaptationCreateSchema.safeParse(body);if(!parsed.success)return validationFailure(parsed.error);return success(await session.project.adaptationStrategy.create(session.project.snapshot,parsed.data.workId,session.project.mode),201);}
  private async updateAdaptationStrategy(id:string,workId:string,body:unknown):Promise<ApiResponse>{const session=this.getSession(id);const parsed=AdaptationStrategyInputSchema.safeParse(body);if(!parsed.success)return validationFailure(parsed.error);return success(await session.project.adaptationStrategy.update(session.project.snapshot,workId,parsed.data,session.project.mode));}
  private async setAdaptationEditorialSource(id:string,workId:string,body:unknown):Promise<ApiResponse>{const session=this.getSession(id);if(session.project.mode!=="READ_WRITE")throw new ApiError(403,"READ_ONLY","El proyecto está abierto en modo solo lectura.");const parsed=z.object({editorialWorkId:z.uuid().nullable()}).strict().safeParse(body);if(!parsed.success)return validationFailure(parsed.error);const documents=await new WritingDocumentStore(session.root).list();const sourceDocuments=await session.project.sources.list();const collection=await new WritingEditorialStore(session.root).read(new Set(documents.map(document=>document.id)),new Set(sourceDocuments.map(source=>source.sourceId)));if(parsed.data.editorialWorkId&&!collection.works.some(work=>work.id===parsed.data.editorialWorkId))throw new ApiError(409,"EDITORIAL_WORK_NOT_FOUND","La obra editorial seleccionada no pertenece a la colección de este proyecto.");const shots=await(await this.videoGenerationService(session)).listShots();const linked=shots.filter(shot=>shot.adaptationLink?.workId===workId&&shot.adaptationLink.narrativeOrigin);const incompatible=linked.find(shot=>shot.adaptationLink!.narrativeOrigin!.editorialWorkId!==parsed.data.editorialWorkId);if(incompatible)throw new ApiError(409,"EDITORIAL_SOURCE_IN_USE","No se puede cambiar la obra editorial: ya hay shots vinculados a un origen narrativo de otra obra.");return success(await session.project.adaptationStrategy.setEditorialWork(session.project.snapshot,workId,parsed.data.editorialWorkId,session.project.mode));}
  private async approveAdaptationStrategy(id:string,workId:string):Promise<ApiResponse>{const session=this.getSession(id);return success(await session.project.adaptationStrategy.approve(session.project.snapshot,workId,session.project.mode));}
  private async applyAdaptationPreset(id:string,workId:string,body:unknown):Promise<ApiResponse>{const session=this.getSession(id);const parsed=adaptationPresetSchema.safeParse(body);if(!parsed.success)return validationFailure(parsed.error);return success(await session.project.adaptationStrategy.applyPreset(session.project.snapshot,workId,parsed.data.fidelity,session.project.mode));}

  private voice(id: string, voiceId: string): ApiResponse {
    const voice = this.getSession(id).project.snapshot.voices.find((item) => item.assetId === voiceId);
    if (!voice) throw new ApiError(404, "ENTITY_NOT_FOUND", "Voice not found");
    return success(voice);
  }

  private async voiceAudio(id: string, voiceId: string): Promise<ApiResponse> {
    const session = this.getSession(id);
    const voice = session.project.snapshot.voices.find((item) => item.assetId === voiceId);
    if (!voice) throw new ApiError(404, "ENTITY_NOT_FOUND", "Voice not found");
    if (!voice.operationalPath) throw new ApiError(404, "MEDIA_NOT_FOUND", "No audio reference is registered for this voice");
    return readSafeMedia(session, voice.operationalPath, "audio");
  }

  private async episodes(id: string): Promise<ApiResponse> { return success(await this.getSession(id).project.production.listEpisodes()); }
  private async episode(id: string, episodeId: string): Promise<ApiResponse> { return success(await this.getSession(id).project.production.getEpisode(episodeId)); }
  private async createEpisode(id: string, body: unknown): Promise<ApiResponse> {
    const session = this.getSession(id);
    const parsed = episodeCreateSchema.safeParse(body);
    if (!parsed.success) return validationFailure(parsed.error);
    if (parsed.data.adaptationBreakdown) {
      await this.validateAdaptationBreakdown(session, parsed.data.adaptationBreakdown);
      const existing = await session.project.production.listEpisodes();
      if (existing.some((episode) => episode.adaptationBreakdown?.link.workId === parsed.data.adaptationBreakdown!.link.workId && episode.adaptationBreakdown.link.strategyId === parsed.data.adaptationBreakdown!.link.strategyId)) throw new ApiError(409, "PILOT_EPISODE_EXISTS", "Esta estrategia ya tiene un episodio piloto.");
    }
    return success(await session.project.production.createEpisode(compact(parsed.data)), 201);
  }
  private async patchEpisode(id: string, episodeId: string, body: unknown): Promise<ApiResponse> {
    const session = this.getSession(id);
    const parsed = episodePatchSchema.safeParse(body);
    if (!parsed.success) return validationFailure(parsed.error);
    const current = await session.project.production.getEpisode(episodeId);
    if (current.adaptationBreakdown) {
      if (current.status !== "DRAFT") throw new ApiError(409, "BREAKDOWN_LOCKED", "Solo se puede editar el desglose mientras el episodio siga en borrador.");
      const suppliedLink = parsed.data.patch.adaptationBreakdown;
      const nextLink = suppliedLink ?? current.adaptationBreakdown;
      if (!nextLink) throw new ApiError(400, "BREAKDOWN_LINK_REQUIRED", "El vínculo de adaptación debe conservarse.");
      if (suppliedLink && (suppliedLink.link.projectId !== current.adaptationBreakdown.link.projectId || suppliedLink.link.workId !== current.adaptationBreakdown.link.workId || suppliedLink.link.strategyId !== current.adaptationBreakdown.link.strategyId || suppliedLink.link.editorialWorkId !== current.adaptationBreakdown.link.editorialWorkId)) throw new ApiError(409, "BREAKDOWN_LINK_IMMUTABLE", "No se puede reasignar el episodio a otra obra o estrategia.");
      await this.validateAdaptationBreakdown(session, nextLink);
      const selected = new Set(nextLink.sourceNodeIds);
      const scenes = await session.project.production.listScenes(current.id);
      const usedOrigin = scenes.find((scene) => scene.narrativeOriginNodeId && !selected.has(scene.narrativeOriginNodeId));
      if (usedOrigin) throw new ApiError(409, "NARRATIVE_ORIGIN_IN_USE", "Quita o cambia primero el origen de una escena antes de retirarlo del episodio.");
    }
    return success(await session.project.production.updateEpisode(episodeId, parsed.data.expectedVersion, compact(parsed.data.patch)));
  }

  private async scenes(id: string, episodeId: string): Promise<ApiResponse> { return success(await this.getSession(id).project.production.listScenes(episodeId)); }
  private async scene(id: string, sceneId: string): Promise<ApiResponse> { return success(await this.getSession(id).project.production.getScene(sceneId)); }
  private async createScene(id: string, episodeId: string, body: unknown): Promise<ApiResponse> {
    const session = this.getSession(id);
    const parsed = sceneCreateSchema.safeParse(body);
    if (!parsed.success) return validationFailure(parsed.error);
    const parent = await session.project.production.getEpisode(episodeId);
    if (parent.adaptationBreakdown) {
      if (parent.status !== "DRAFT") throw new ApiError(409, "BREAKDOWN_LOCKED", "Solo se pueden editar escenas mientras el episodio siga en borrador.");
      if (parsed.data.narrativeOriginNodeId) await this.validateNarrativeOrigin(session, parent, parsed.data.narrativeOriginNodeId);
    }
    return success(await session.project.production.createScene({ ...compact(parsed.data), episodeId }), 201);
  }
  private async patchScene(id: string, sceneId: string, body: unknown): Promise<ApiResponse> {
    const session = this.getSession(id);
    const parsed = scenePatchSchema.safeParse(body);
    if (!parsed.success) return validationFailure(parsed.error);
    const current = await session.project.production.getScene(sceneId);
    const parent = await session.project.production.getEpisode(current.episodeId);
    if (parent.adaptationBreakdown) {
      if (parent.status !== "DRAFT") throw new ApiError(409, "BREAKDOWN_LOCKED", "Solo se pueden editar escenas mientras el episodio siga en borrador.");
      if (parsed.data.patch.narrativeOriginNodeId) await this.validateNarrativeOrigin(session, parent, parsed.data.patch.narrativeOriginNodeId);
    }
    return success(await session.project.production.updateScene(sceneId, parsed.data.expectedVersion, compact(parsed.data.patch)));
  }

  private async validateAdaptationBreakdown(session: RuntimeProjectSession, breakdown: NonNullable<z.infer<typeof episodeCreateSchema>["adaptationBreakdown"]>): Promise<void> {
    if (session.project.mode !== "READ_WRITE") throw new ApiError(403, "READ_ONLY", "El proyecto está abierto en modo solo lectura.");
    const { link, sourceNodeIds } = breakdown;
    const view = await session.project.adaptationStrategy.get(session.project.snapshot, link.workId);
    const strategy = view.strategy;
    if (!strategy || strategy.strategyId !== link.strategyId || strategy.approvalStatus !== "APPROVED" || strategy.upstreamStatus !== "CURRENT" || !view.effectiveReady) throw new ApiError(409, "STRATEGY_NOT_APPROVED", "El desglose requiere la estrategia aprobada, vigente y lista seleccionada.");
    if (strategy.editorialWorkId !== link.editorialWorkId || strategy.projectId !== link.projectId) throw new ApiError(409, "EDITORIAL_WORK_MISMATCH", "La estrategia no está vinculada a esta obra editorial de este proyecto.");
    const nodes = await this.editorialNodes(session);
    if (!sourceNodeIds.length || sourceNodeIds.some((id) => !nodes.some((node) => node.id === id && node.workId === link.editorialWorkId))) throw new ApiError(409, "SOURCE_NODE_NOT_FOUND", "Selecciona unidades narrativas de la obra editorial vinculada.");
  }

  private async validateNarrativeOrigin(session: RuntimeProjectSession, episode: Episode, nodeId: string): Promise<void> {
    const link = episode.adaptationBreakdown;
    if (!link || !link.sourceNodeIds.includes(nodeId)) throw new ApiError(409, "NARRATIVE_ORIGIN_OUT_OF_SCOPE", "El origen debe pertenecer a las unidades elegidas para este episodio.");
    const nodes = await this.editorialNodes(session);
    if (!nodes.some((node) => node.id === nodeId && node.workId === link.link.editorialWorkId)) throw new ApiError(409, "NARRATIVE_ORIGIN_NOT_FOUND", "La unidad narrativa ya no pertenece a la obra editorial vinculada.");
  }

  private async editorialNodes(session: RuntimeProjectSession) {
    const documents = await new WritingDocumentStore(session.root).list();
    const sources = await session.project.sources.list();
    const collection = await new WritingEditorialStore(session.root).read(new Set(documents.map((document) => document.id)), new Set(sources.map((source) => source.sourceId)));
    return collection.nodes;
  }

  private async shots(id: string, sceneId: string): Promise<ApiResponse> { return success(await this.getSession(id).project.production.listShots(sceneId)); }
  private async shot(id: string, shotId: string): Promise<ApiResponse> { return success(await this.getSession(id).project.production.getShot(shotId)); }
  private async createShot(id: string, sceneId: string, body: unknown): Promise<ApiResponse> {
    const session = this.getSession(id);
    const parsed = shotCreateSchema.safeParse(body);
    if (!parsed.success) return validationFailure(parsed.error);
    return success(await session.project.production.createShot({ ...compact(parsed.data), sceneId }), 201);
  }
  private async patchShot(id: string, shotId: string, body: unknown): Promise<ApiResponse> {
    const session = this.getSession(id);
    const parsed = shotPatchSchema.safeParse(body);
    if (!parsed.success) return validationFailure(parsed.error);
    return success(await session.project.production.updateShot(shotId, parsed.data.expectedVersion, compact(parsed.data.patch)));
  }

  private async rebuildIndex(id: string): Promise<ApiResponse> {
    const session = this.getSession(id);
    await session.project.production.rebuildProjectIndex();
    this.options.log?.("index.rebuild");
    return success({ rebuild_status: "SUCCEEDED" });
  }
}

export function isProtectedReadOnlyRoot(root: string): boolean {
  const configured = (process.env.OPENPRODUCTION_READ_ONLY_ROOTS ?? process.env.VERTORIA_READ_ONLY_ROOTS ?? "").split(";").filter(Boolean).map((entry) => resolve(entry));
  return configured.some((candidate) => samePath(candidate, root));
}

function samePath(left: string, right: string): boolean {
  const normalize = (value: string) => resolve(value).replace(/[\\/]+$/, "").toLocaleLowerCase("en-US");
  return normalize(left) === normalize(right);
}

function portableMetadata(snapshot: LocalProjectSession["snapshot"]): Record<string, unknown> {
  return { name: snapshot.metadata.name, format: snapshot.metadata.format, project_kind: snapshot.metadata.projectKind, project_id: snapshot.metadata.projectId, schema_version: snapshot.metadata.schemaVersion, created_at: snapshot.metadata.createdAt };
}

function decodeSegment(value: string): string {
  try { return decodeURIComponent(value); }
  catch { throw new ApiError(400, "INVALID_INPUT", "Malformed route parameter"); }
}

function validHost(value: string | string[] | undefined): boolean {
  if (typeof value !== "string") return false;
  try { return isLoopbackHostname(new URL(`http://${value}`).hostname); }
  catch { return false; }
}

function validOrigin(origin: string | string[] | undefined, host: string | string[] | undefined): boolean {
  if (origin === undefined) return true;
  if (typeof origin !== "string" || typeof host !== "string") return false;
  try {
    const parsedOrigin = new URL(origin);
    const parsedHost = new URL(`http://${host}`);
    const localUiOrigin = process.env.VERTORIA_DEV_ORIGIN ?? "http://127.0.0.1:5173";
    return parsedOrigin.protocol === "http:" && isLoopbackHostname(parsedOrigin.hostname) &&
      (parsedOrigin.host === parsedHost.host || origin === localUiOrigin);
  } catch { return false; }
}

function isLoopbackHostname(hostname: string): boolean {
  const host = hostname.toLocaleLowerCase("en-US").replace(/^\[|\]$/g, "");
  return host === "localhost" || host === "::1" || (isIP(host) === 4 && host.startsWith("127."));
}

function success(data: unknown, statusCode = 200): ApiResponse { return { statusCode, body: { data } }; }
function requiredIfMatch(value: string | string[] | undefined): string {
  if (value === undefined) throw new ApiError(428, "DOCUMENT_PRECONDITION_REQUIRED", "If-Match is required for an existing writing document");
  if (typeof value !== "string" || value === "*" || value.startsWith("W/") || value.includes(",")) throw new ApiError(400, "INVALID_DOCUMENT_ETAG", "A single strong document ETag is required");
  const match = value.match(/^"([a-f0-9]{64})"$/i);
  if (!match) throw new ApiError(400, "INVALID_DOCUMENT_ETAG", "A single strong document ETag is required");
  return match[1]!;
}
function requiredLease(value: string | string[] | undefined): string {
  if (value === undefined) throw new ApiError(428, "WRITING_LEASE_REQUIRED", "An active writing lease is required");
  if (typeof value !== "string" || value.length < 32 || value.length > 128) throw new ApiError(400, "INVALID_WRITING_LEASE", "The writing lease token is invalid");
  return value;
}
function requiredWritingClient(value: string | string[] | undefined): string {
  if (typeof value !== "string" || !/^[a-zA-Z0-9_-]{16,128}$/.test(value)) throw new ApiError(400, "INVALID_WRITING_CLIENT", "A valid ephemeral editor client identifier is required");
  return value;
}
function compact<T extends Record<string, unknown>>(value: T): { [K in keyof T]: Exclude<T[K], undefined> } {
  return Object.fromEntries(Object.entries(value).filter(([, item]) => item !== undefined)) as { [K in keyof T]: Exclude<T[K], undefined> };
}
function failure(statusCode: number, code: string, message: string, details?: unknown): ApiResponse {
  return { statusCode, body: { error: { code, message, ...(details === undefined ? {} : { details }) } } };
}
function validationFailure(error: z.ZodError): ApiResponse {
  const issues = error.issues.map((issue) => ({ path: issue.path.map(String).join("."), code: issue.code }));
  return failure(400, "INVALID_INPUT", "Request body is invalid", { issues });
}

class ApiError extends Error {
  constructor(readonly statusCode: number, readonly code: string, message: string) { super(message); }
}

const allowedMedia: Record<string, { category: "image" | "audio" | "video"; mime: string; signature: (bytes: Uint8Array) => boolean }> = {
  ".png": { category: "image", mime: "image/png", signature: (b) => b.length >= 8 && [137, 80, 78, 71, 13, 10, 26, 10].every((value, index) => b[index] === value) },
  ".jpg": { category: "image", mime: "image/jpeg", signature: (b) => b.length >= 3 && b[0] === 255 && b[1] === 216 && b[2] === 255 },
  ".jpeg": { category: "image", mime: "image/jpeg", signature: (b) => b.length >= 3 && b[0] === 255 && b[1] === 216 && b[2] === 255 },
  ".webp": { category: "image", mime: "image/webp", signature: (b) => ascii(b, 0, 4) === "RIFF" && ascii(b, 8, 4) === "WEBP" },
  ".gif": { category: "image", mime: "image/gif", signature: (b) => ["GIF87a", "GIF89a"].includes(ascii(b, 0, 6)) },
  ".wav": { category: "audio", mime: "audio/wav", signature: (b) => ascii(b, 0, 4) === "RIFF" && ascii(b, 8, 4) === "WAVE" },
  ".mp3": { category: "audio", mime: "audio/mpeg", signature: (b) => ascii(b, 0, 3) === "ID3" || (b[0] === 255 && (b[1]! & 224) === 224) },
  ".ogg": { category: "audio", mime: "audio/ogg", signature: (b) => ascii(b, 0, 4) === "OggS" },
  ".m4a": { category: "audio", mime: "audio/mp4", signature: (b) => ascii(b, 4, 4) === "ftyp" },
  ".mp4": { category: "video", mime: "video/mp4", signature: (b) => b.length >= 12 && ascii(b, 4, 4) === "ftyp" },
};

async function readSafeMedia(session: RuntimeProjectSession, relativePath: string, category: "image" | "audio" | "video", expectedSha256?: string): Promise<ApiResponse> {
  let bytes: Uint8Array;
  try { bytes = await session.project.readBytes(relativePath as RelativeProjectPath); }
  catch (error) {
    const code = typeof error === "object" && error !== null && "code" in error ? String((error as { code?: unknown }).code) : "";
    const cause = typeof error === "object" && error !== null && "cause" in error ? (error as { cause?: unknown }).cause : undefined;
    const causeCode = typeof cause === "object" && cause !== null && "code" in cause ? String((cause as { code?: unknown }).code) : "";
    if (code === "PATH_ESCAPE") throw new ApiError(422, "PATH_ESCAPE", "Referenced media path is outside the project boundary");
    if (code === "ENOENT" || code === "ENOTDIR" || causeCode === "ENOENT" || causeCode === "ENOTDIR") throw new ApiError(404, "MEDIA_NOT_FOUND", "Referenced media file was not found");
    throw new ApiError(500, "MEDIA_READ_FAILED", "Referenced media could not be read safely");
  }
  if (expectedSha256 && createHash("sha256").update(bytes).digest("hex") !== expectedSha256) {
    throw new ApiError(409, "MEDIA_INTEGRITY_FAILED", "Recovered preview did not match its migration inventory checksum");
  }
  const extensionFormat = allowedMedia[extname(relativePath).toLowerCase()];
  const detectedFormat = Object.values(allowedMedia).find((candidate) => candidate.category === category && candidate.signature(bytes));
  const format = category === "image" ? detectedFormat : extensionFormat;
  if (!format || format.category !== category) throw new ApiError(415, "UNSUPPORTED_MEDIA_TYPE", "Referenced media format is not supported");
  const limit = category === "image" ? 20 * 1024 * 1024 : category === "audio" ? 50 * 1024 * 1024 : 250 * 1024 * 1024;
  if (bytes.byteLength > limit) throw new ApiError(413, "MEDIA_TOO_LARGE", "Referenced media exceeds the preview size limit");
  if (!format.signature(bytes)) throw new ApiError(415, "UNSUPPORTED_MEDIA_TYPE", "Referenced media content is not a supported format");
  return { statusCode: 200, body: {}, bytes, contentType: format.mime };
}

type RecoveredVisual = { assetId: string; displayName: string; type: string; status: string; path: string; sha256: string };
async function findRegisteredSourceHashPaths(session: RuntimeProjectSession): Promise<Map<string, RelativeProjectPath[]>> {
  const output = new Map<string, RelativeProjectPath[]>();
  const registryPath = session.project.snapshot.metadata.assetRegistryPath;
  const root = registryPath.split("/").slice(0, -1).join("/");
  if (!root || !isSafeRelativeProjectPath(root)) return output;
  const expected = new Set(session.project.snapshot.assets.flatMap((asset) => Object.values(asset.sourceHashes ?? []).filter((hash) => /^[a-f0-9]{64}$/i.test(hash)).map((hash) => hash.toLowerCase())));
  if (!expected.size) return output;
  const pending: { path: RelativeProjectPath; depth: number }[] = [{ path: root as RelativeProjectPath, depth: 0 }];
  let visited = 0;
  while (pending.length && visited < 20_000) {
    const current = pending.pop()!;
    let entries: RelativeProjectPath[];
    try { entries = await session.project.list(current.path); } catch { continue; }
    for (const entry of entries) {
      visited++;
      try {
        const info = await session.project.stat(entry);
        if (info.isDirectory && current.depth < 14) pending.push({ path: entry, depth: current.depth + 1 });
        else if (info.isFile && /\.(png|jpe?g|webp|gif|bmp|avif)$/i.test(entry)) {
          const bytes = await session.project.readBytes(entry);
          if (bytes.byteLength > 20 * 1024 * 1024) continue;
          const hash = createHash("sha256").update(bytes).digest("hex");
          if (expected.has(hash)) output.set(hash, [...(output.get(hash) ?? []), entry]);
        }
      } catch { /* Storage containment checks reject missing and external links. */ }
      if (visited >= 20_000) break;
    }
  }
  return output;
}
async function findRecoveredVisuals(session: RuntimeProjectSession): Promise<RecoveredVisual[]> {
  try {
    const manifest = JSON.parse(await session.project.readText("project.sds.json" as RelativeProjectPath)) as { migration_source?: string; archive_root?: string };
    const root = manifest.migration_source;
    if (!root || !isSafeRelativeProjectPath(root)) return [];
    const join = (base: string, child: string) => `${base.replace(/\/$/, "")}/${child}`;
    const audit = await session.project.readText(join(root, "02_assets/dreamina-local-map.json") as RelativeProjectPath);
    const map = JSON.parse(audit) as { records?: { dreamina_id?: string; dreamina_file?: string; local_id?: string; local_file?: string; match_type?: string; file_role?: string }[] };
    const csv = await session.project.readText(join(root, "01_inventory/inventory.csv") as RelativeProjectPath);
    const rows = parseCsv(csv);
    const records = (map.records ?? []).filter((record) => record.local_id && record.local_id === record.dreamina_id && record.match_type === "LIKELY_MATCH" && record.file_role === "MAIN_IMAGE" && record.local_file && isSafeRelativeProjectPath(record.local_file));
    const targetNames = new Set(records.map((record) => record.local_file!.split("/").at(-1)!));
    const filesByName = await findProjectFilesByName(session, targetNames);
    const output: RecoveredVisual[] = [];
    for (const record of records) {
      const asset = session.project.snapshot.assets.find((item) => item.assetId === record.local_id && item.canonicalStatus === "HISTORICAL");
      if (!asset) continue;
      const row = rows.slice(1).find((fields) => fields[0] === "LOCAL" && fields[16] === record.local_id && fields[1] === record.local_file);
      if (!row || !/^([a-f0-9]{64})$/i.test(row[6] ?? "") || !/^image\/(png|jpeg|webp)$/i.test(row[7] ?? "")) continue;
      const expectedHash = row[6]!.toLowerCase();
      const basename = record.local_file!.split("/").at(-1)!;
      const candidatePath = await uniqueExistingInventoryFile(session, filesByName.get(basename) ?? []);
      if (!candidatePath) continue;
      output.push({ assetId: asset.assetId, displayName: asset.displayName, type: asset.type, status: asset.canonicalStatus, path: candidatePath, sha256: expectedHash });
    }

    // Dreamina-only historical records have no local comparator. Resolve their registered
    // Dreamina provenance through the migration inventory, then look only at the matching
    // relative location under the declared archive's migration-source directories.
    const archiveRoot = manifest.archive_root;
    if (archiveRoot && isSafeRelativeProjectPath(archiveRoot)) {
      const archiveSourcesRoot = join(archiveRoot, "MIGRATION_SOURCES");
      const archiveVersions = (await session.project.list(archiveSourcesRoot as RelativeProjectPath).catch(() => []))
        .filter((entry) => /^DREAMINA_[A-Za-z0-9_-]+$/.test(entry.split("/").at(-1) ?? ""));
      const header = rows[0] ?? [];
      const column = (name: string, fallback: number) => { const index = header.indexOf(name); return index >= 0 ? index : fallback; };
      const sourceCol = column("source", 0), pathCol = column("relative_path", 1), hashCol = column("sha256", 6), mimeCol = column("mime", 7);
      const canonicalIdCol = column("canonical_asset_id", 13);
      const dreaminaRecords = (map.records ?? []).filter((record) => record.match_type === "DREAMINA_ONLY" && record.file_role === "MAIN_IMAGE" && record.dreamina_id && record.dreamina_file && isSafeRelativeProjectPath(record.dreamina_file));
      for (const record of dreaminaRecords) {
        const asset = session.project.snapshot.assets.find((item) => item.assetId === record.dreamina_id && item.canonicalStatus === "HISTORICAL");
        if (!asset || !asset.referencePaths.includes(record.dreamina_file! as RelativeProjectPath)) continue;
        const inventoryRow = rows.slice(1).find((fields) => fields[sourceCol] === "DREAMINA" && fields[pathCol] === record.dreamina_file && fields[canonicalIdCol] === asset.assetId);
        const expectedHash = inventoryRow?.[hashCol]?.toLowerCase();
        if (!expectedHash || !/^[a-f0-9]{64}$/.test(expectedHash) || !/^image\/(png|jpeg|webp)$/i.test(inventoryRow?.[mimeCol] ?? "")) continue;
        const marker = "/DREAMINA_SNAPSHOT/";
        const markerIndex = record.dreamina_file!.indexOf(marker);
        if (markerIndex < 0) continue;
        const archiveSuffix = record.dreamina_file!.slice(markerIndex + marker.length);
        if (!isSafeRelativeProjectPath(archiveSuffix)) continue;
        const candidates = archiveVersions.map((version) => join(version, archiveSuffix) as RelativeProjectPath);
        const candidatePath = await uniqueExistingInventoryFile(session, candidates);
        if (candidatePath && !output.some((item) => item.assetId === asset.assetId)) {
          output.push({ assetId: asset.assetId, displayName: asset.displayName, type: asset.type, status: asset.canonicalStatus, path: candidatePath, sha256: expectedHash });
        }
      }
    }
    return output;
  } catch { return []; }
}
function isSafeRelativeProjectPath(value: string): boolean { return Boolean(value) && !value.startsWith("/") && !/^[a-z]:/i.test(value) && !value.includes("\\") && value.split("/").every((part) => part && part !== "." && part !== ".."); }
async function findProjectFilesByName(session: RuntimeProjectSession, names: Set<string>): Promise<Map<string, RelativeProjectPath[]>> {
  const output = new Map<string, RelativeProjectPath[]>();
  const pending: { path: RelativeProjectPath; depth: number }[] = [{ path: "" as RelativeProjectPath, depth: 0 }]; let visited = 0;
  while (pending.length && visited < 20_000) {
    const current = pending.pop()!; let entries: RelativeProjectPath[];
    try { entries = await session.project.list(current.path); } catch { continue; }
    for (const entry of entries) {
      visited++; const name = entry.split("/").at(-1)!;
      try { const stat = await session.project.stat(entry); if (stat.isFile && names.has(name)) output.set(name, [...(output.get(name) ?? []), entry]); else if (stat.isDirectory && current.depth < 14) pending.push({ path: entry, depth: current.depth + 1 }); } catch { /* Reject invalid or external filesystem links. */ }
      if (visited >= 20_000) break;
    }
  }
  return output;
}
async function uniqueExistingInventoryFile(session: RuntimeProjectSession, candidates: RelativeProjectPath[]): Promise<RelativeProjectPath | undefined> {
  const existing: RelativeProjectPath[] = [];
  for (const candidate of candidates) {
    try { if ((await session.project.stat(candidate)).isFile) existing.push(candidate); } catch { /* Ignore missing paths and links rejected by storage containment checks. */ }
  }
  return existing.length === 1 ? existing[0] : undefined;
}
function parseCsv(value: string): string[][] {
  const rows: string[][] = []; let row: string[] = []; let field = ""; let quoted = false;
  for (let i = 0; i < value.length; i++) { const char = value[i]!; if (quoted) { if (char === '"' && value[i + 1] === '"') { field += '"'; i++; } else if (char === '"') quoted = false; else field += char; } else if (char === '"') quoted = true; else if (char === ",") { row.push(field); field = ""; } else if (char === "\n") { row.push(field.replace(/\r$/, "")); rows.push(row); row = []; field = ""; } else field += char; }
  if (field || row.length) { row.push(field.replace(/\r$/, "")); rows.push(row); } return rows;
}

function ascii(bytes: Uint8Array, start: number, length: number): string {
  return String.fromCharCode(...bytes.subarray(start, start + length));
}

function warningSeverity(code: string): "INFO" | "WARNING" | "ERROR" {
  if (code === "LEGACY_METADATA_PRESENT" || code === "MISSING_OPTIONAL_DOCUMENT" || code === "UNKNOWN_OPTIONAL_FIELD") return "INFO";
  if (code === "ALIAS_CONFLICT" || code === "ALIAS_COLLISION" || code === "ALIAS_TARGET_MISSING") return "ERROR";
  return "WARNING";
}

function mapError(error: unknown): ApiResponse {
  if (error instanceof ApiError) return failure(error.statusCode, error.code, error.message);
  if (error instanceof WritingDocumentStoreError) return failure(error.statusCode, error.code, error.message);
  if (error instanceof WritingEditorialStoreError) return failure(error.statusCode, error.code, error.message);
  if (error instanceof WritingConcurrencyError) return failure(error.statusCode, error.code, error.message);
  if (error instanceof NarrativeIdentityError) {
    const status = error.code === "READ_ONLY" ? 403
      : ["IDENTITY_NOT_FOUND", "RELATIONSHIP_NOT_FOUND", "RELATIONSHIP_TYPE_NOT_FOUND"].includes(error.code) ? 404
      : ["REVISION_CONFLICT", "IDEMPOTENCY_CONFLICT", "IDENTITY_ID_CONFLICT", "RELATIONSHIP_TYPE_UNAVAILABLE", "WORK_NOT_FOUND", "WORKS_STALE"].includes(error.code) ? 409
      : ["INVALID_IDENTITY_REGISTRY", "INVALID_IDENTITY_PATH", "IDENTITY_WRITE_FAILED"].includes(error.code) ? 422
      : 400;
    return failure(status, error.code, error.message);
  }
  if (error instanceof VideoGenerationError) return failure(error.status, error.code, error.message);
  if (error instanceof EvoLinkProviderError) return failure(error.status, error.code, error.message);
  if (error instanceof SourceLibraryError) {
    const status = error.code === "READ_ONLY" ? 403
      : error.code === "SOURCE_NOT_FOUND" || error.code === "SOURCE_FILE_MISSING" || error.code === "LEGACY_CHAPTER_MISSING" ? 404
      : error.code === "SOURCE_TOO_LARGE" ? 413
      : error.code === "UNSUPPORTED_FILE_TYPE" ? 415
      : error.code === "INVALID_SOURCE_MANIFEST" || error.code === "INVALID_SOURCE_PATH" || error.code === "SOURCE_IDENTITY_CONFLICT" || error.code === "SOURCE_DUPLICATE_CONFLICT" || error.code === "INVALID_SOURCE_ADOPTION" || error.code === "CHAPTER_EXTRACTION_FAILED" ? 422
      : error.code === "INVALID_TEXT_ENCODING" || error.code === "INVALID_SOURCE_FILE" || error.code === "INVALID_SOURCE_PATH" || error.code === "INVALID_DOCUMENT" ? 400
      : 500;
    return failure(status, error.code, error.message);
  }
  if (error instanceof ExistingNarrativeSourceAdoptionError) return failure(error.code === "READ_ONLY" ? 403 : 400, error.code, error.message);
  if(error instanceof ProjectDiscoveryError){const status=error.code==="CANDIDATE_NOT_FOUND"||error.code==="DISCOVERY_NOT_FOUND"?404:error.code==="NO_SOURCES"||error.code==="NO_NORMALIZED_SOURCES"||error.code==="DISCOVERY_STALE"?409:400;return failure(status,error.code,error.message);}
  if(error instanceof NarrativeEntityError){const status=["CANDIDATE_NOT_FOUND","ALIAS_CANDIDATE_NOT_FOUND","EXTRACTION_NOT_FOUND"].includes(error.code)?404:["NO_SOURCES","NO_NORMALIZED_SOURCES","DISCOVERY_REQUIRED","DISCOVERY_STALE","EXTRACTION_STALE"].includes(error.code)?409:error.code==="INVALID_ENTITY_EXTRACTION"||error.code==="INVALID_ENTITY_PATH"?422:400;return failure(status,error.code,error.message);}
  if(error instanceof NarrativeCanonReviewError){const status=["FACT_CANDIDATE_NOT_FOUND","CONFLICT_NOT_FOUND"].includes(error.code)?404:["DISCOVERY_REQUIRED","DISCOVERY_STALE","ENTITIES_STALE","ENTITIES_REQUIRED","NO_NORMALIZED_SOURCES","FACT_EXTRACTION_STALE","CONFLICT_REQUIRES_RESOLUTION","AI_PROPOSAL_STALE","AI_INPUTS_STALE"].includes(error.code)?409:error.code==="AI_PROVIDER_UNAVAILABLE"?503:error.code==="INVALID_NARRATIVE_CANON"||error.code==="INVALID_NARRATIVE_CANON_PATH"||error.code==="INVALID_AI_PROPOSAL_ARTIFACT"||error.code==="INVALID_AI_REVIEW_STATE"?422:400;return failure(status,error.code,error.message);}
  if(error instanceof ProjectBibleError){const status=error.code==="READ_ONLY"?403:error.code==="NOTE_NOT_FOUND"?404:error.code==="REVISION_CONFLICT"?409:error.code==="INVALID_BIBLE"||error.code==="UNSAFE_PATH"?422:400;return failure(status,error.code,error.message);}
  if(error instanceof NarrativeTimelineError){const status=error.code==="READ_ONLY"?403:error.code==="EVENT_NOT_FOUND"?404:error.code==="REVISION_CONFLICT"?409:error.code==="INVALID_TIMELINE"||error.code==="UNSAFE_PATH"?422:400;return failure(status,error.code,error.message);}
  if(error instanceof AdaptationStrategyError){const status=error.code==="READ_ONLY"?403:["STRATEGY_NOT_FOUND","WORK_NOT_FOUND"].includes(error.code)?404:["BIBLE_REQUIRED","BIBLE_STALE","STRATEGY_STALE","MISSING_REFERENCES","STRATEGY_ALREADY_EXISTS"].includes(error.code)?409:["INVALID_STRATEGY_ARTIFACT","UNSAFE_PATH"].includes(error.code)?422:400;return failure(status,error.code,error.message);}
  if (error instanceof ProjectCreationError) {
    if (error.code === "PROJECT_ALREADY_EXISTS") return failure(409, error.code, error.message);
    if (error.code === "PROJECT_CREATION_FAILED") return failure(500, error.code, error.message);
    return failure(400, error.code, error.message);
  }
  if (error instanceof StudioError) {
    switch (error.code) {
      case "PROJECT_NOT_WRITABLE": return failure(403, "READ_ONLY", "Project session is READ_ONLY");
      case "INVALID_ENTITY_CODE": return failure(400, "INVALID_ENTITY_CODE", "Entity code is invalid");
      case "ENTITY_ALREADY_EXISTS": return failure(409, "ENTITY_ALREADY_EXISTS", "Entity already exists");
      case "PARENT_NOT_FOUND":
      case "ENTITY_NOT_FOUND": return failure(404, "ENTITY_NOT_FOUND", "Requested entity was not found");
      case "VERSION_CONFLICT": return failure(409, "VERSION_CONFLICT", "Entity version is stale", safeVersionDetails(error.details));
      case "INVALID_AUTHORITATIVE_DOCUMENT": return failure(422, "INVALID_AUTHORITATIVE_DOCUMENT", "Authoritative project data is invalid");
      case "SQLITE_PROJECTION_ERROR": return failure(500, "INDEX_REBUILD_FAILED", "Project index could not be rebuilt");
    }
  }
  if (error instanceof ProjectOpenError) {
    if (error.code === "MISSING_REQUIRED_MANIFEST" || error.code === "PROJECT_STORAGE_ERROR") return failure(400, "INVALID_PROJECT_ROOT", "Project root is not a valid readable SDS project");
    if (error.code === "PATH_ESCAPE") return failure(422, "INVALID_PROJECT", "Project contains an invalid relative path");
    return failure(422, "INVALID_PROJECT", "Project manifest or required data is invalid");
  }
  return failure(500, "UNEXPECTED_ERROR", "An unexpected server error occurred");
}

function validateVideoParameters(model: import("../../../packages/core/src/domain/evolink-video.js").EvoLinkVideoModel, parameters: RealVideoParameters): void {
  if (parameters.duration < model.duration.min || parameters.duration > model.duration.max || (model.duration.values && !model.duration.values.includes(parameters.duration))) throw new EvoLinkProviderError("VIDEO_DURATION_INVALID", 422, "La duraciÃ³n no estÃ¡ permitida por el modelo seleccionado.");
  if (!model.resolutions.includes(parameters.quality)) throw new EvoLinkProviderError("VIDEO_QUALITY_INVALID", 422, "La resoluciÃ³n no estÃ¡ permitida por el modelo seleccionado.");
  if (!model.aspectRatios.includes(parameters.aspectRatio)) throw new EvoLinkProviderError("VIDEO_ASPECT_RATIO_INVALID", 422, "La proporciÃ³n no estÃ¡ permitida por el modelo seleccionado.");
  if (model.generationAudioParameter !== "generate_audio" && parameters.generateAudio) throw new EvoLinkProviderError("VIDEO_AUDIO_UNSUPPORTED", 422, "El modelo no tiene verificada la generaciÃ³n de audio nativo.");
}

function videoEstimateHash(sessionId: string, value: { shotId: string; modelId: string; parameters: RealVideoParameters; referenceAssetIds: string[]; referenceFiles?: ReferenceFileChoice[] }): string {
  return createHash("sha256").update(JSON.stringify({ sessionId, shotId: value.shotId, modelId: value.modelId, parameters: value.parameters, referenceAssetIds: value.referenceAssetIds, referenceFiles: value.referenceFiles ?? [] })).digest("hex");
}

function safeVersionDetails(details: Record<string, string> | undefined): Record<string, string> | undefined {
  if (!details) return undefined;
  const safe: Record<string, string> = {};
  if (details.expected) safe.expected = details.expected;
  if (details.actual) safe.actual = details.actual;
  return Object.keys(safe).length ? safe : undefined;
}

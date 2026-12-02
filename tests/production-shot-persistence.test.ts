import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { ProjectSnapshot } from "../packages/core/src/domain/model.js";
import { VideoGenerationService } from "../packages/core/src/application/video-generation.js";
import { LocalProjectStorage } from "../packages/core/src/infrastructure/storage/local-project-storage.js";
import { openLocalProject } from "../packages/core/src/infrastructure/open-local-project.js";
import type { VideoProvider } from "../packages/core/src/application/video-generation.js";
import { VertoriaApplicationApi } from "../apps/server/src/application-api.js";
import { makeFixtureCopy } from "./helpers.js";
import { FileRecentProjectsStore } from "../apps/server/src/recent-projects-store.js";
import { WritingEditorialStore } from "../apps/server/src/writing-editorial-store.js";

const png1x1 = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+nmZsAAAAASUVORK5CYII=", "base64");
const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true })));
});

async function createFixture(mode: "READ_WRITE" | "READ_ONLY") {
  const root = await mkdtemp(path.join(os.tmpdir(), "vertoria-shot-persistence-"));
  roots.push(root);
  await mkdir(path.join(root, "assets"), { recursive: true });
  await writeFile(path.join(root, "assets", "frame.png"), png1x1);
  await writeFile(path.join(root, "assets", "char.png"), png1x1);

  const snapshot: ProjectSnapshot = {
    assets: [
      {
        assetId: "FRAME_01",
        displayName: "Fotograma 01",
        type: "FRAME",
        canonicalStatus: "ACTIVE_REFERENCE",
        localPath: "assets/frame.png",
        previewPath: "assets/frame.png",
        referencePaths: [],
        aliases: [],
      },
      {
        assetId: "FRAME_02",
        displayName: "Fotograma 02",
        type: "FRAME",
        canonicalStatus: "ACTIVE_REFERENCE",
        localPath: "assets/frame.png",
        previewPath: "assets/frame.png",
        referencePaths: [],
        aliases: [],
      },
      {
        assetId: "CHAR_01",
        displayName: "Personaje 01",
        type: "CHARACTER",
        canonicalStatus: "ACTIVE_REFERENCE",
        localPath: "assets/char.png",
        previewPath: "assets/char.png",
        referencePaths: [],
        aliases: [],
      },
    ],
    voices: [],
    metadata: { projectId: "test-proj-01", name: "Test Project", format: "SDS" },
  } as unknown as ProjectSnapshot;

  const mockProvider: VideoProvider = {
    providerId: "mock-provider",
    modelId: "mock-model",
    createGeneration: async () => ({ jobId: "mock-job", status: "SUCCEEDED" }),
    getGenerationStatus: async () => ({ jobId: "mock-job", status: "SUCCEEDED" }),
    retrieveResult: async () => new Uint8Array([]),
  };

  const storage = new LocalProjectStorage(root);
  const service = new VideoGenerationService(mode, storage, snapshot, mockProvider);
  return { root, storage, service, snapshot, mockProvider };
}

describe("Production V3 Shot Persistence (Hito 1.3)", () => {
  it("saves a shot in READ_WRITE mode and writes JSON to .studio/video-generation/shots/{shotId}.json", async () => {
    const { root, service } = await createFixture("READ_WRITE");

    const validSha256 = "a".repeat(64);
    const created = await service.createShot({
      name: "Toma de prueba",
      prompt: "Cámara lenta acercándose al personaje",
      referenceAssetId: "FRAME_01",
      referenceAssetIds: ["CHAR_01"],
      referenceFiles: [
        { assetId: "CHAR_01", path: "assets/char.png", sha256: validSha256 },
      ],
      modelId: "seedance-2.0-mini-image-to-video",
      durationSeconds: 5,
      quality: "720p",
      aspectRatio: "9:16",
      generateAudio: true,
    });

    expect(created.shotId).toBeDefined();
    expect(created.name).toBe("Toma de prueba");
    expect(created.prompt).toBe("Cámara lenta acercándose al personaje");
    expect(created.referenceAssetId).toBe("FRAME_01");
    expect(created.referenceAssetIds).toEqual(["CHAR_01"]);
    expect(created.referenceFiles).toEqual([
      { assetId: "CHAR_01", path: "assets/char.png", sha256: validSha256, provenance: "REGISTERED_PATH" },
    ]);
    expect(created.modelId).toBe("seedance-2.0-mini-image-to-video");
    expect(created.durationSeconds).toBe(5);
    expect(created.quality).toBe("720p");
    expect(created.aspectRatio).toBe("9:16");
    expect(created.generateAudio).toBe(true);

    const shotFilePath = path.join(root, ".studio", "video-generation", "shots", `${created.shotId}.json`);
    const fileContent = JSON.parse(await readFile(shotFilePath, "utf8"));
    expect(fileContent.shotId).toBe(created.shotId);
    expect(fileContent.name).toBe("Toma de prueba");
    expect(fileContent.referenceAssetId).toBe("FRAME_01");
    expect(fileContent.referenceAssetIds).toEqual(["CHAR_01"]);
    expect(fileContent.modelId).toBe("seedance-2.0-mini-image-to-video");
    expect(fileContent.durationSeconds).toBe(5);
    expect(fileContent.aspectRatio).toBe("9:16");
    expect(fileContent.generateAudio).toBe(true);
  });

  it("rejects saving a shot when mode is READ_ONLY", async () => {
    const { service } = await createFixture("READ_ONLY");

    await expect(
      service.createShot({
        prompt: "No se debe guardar en solo lectura",
        referenceAssetId: "FRAME_01",
        durationSeconds: 5,
      })
    ).rejects.toThrow(/solo lectura/);
  });

  it("lists all saved shots and restores their configuration across re-opens", async () => {
    const { root, service, snapshot, mockProvider } = await createFixture("READ_WRITE");

    const shot1 = await service.createShot({
      name: "Toma 1",
      prompt: "Primer plano",
      referenceAssetId: "FRAME_01",
      aspectRatio: "9:16",
      durationSeconds: 4,
    });

    const shot2 = await service.createShot({
      name: "Toma 2",
      prompt: "Plano general",
      referenceAssetId: "FRAME_02",
      aspectRatio: "16:9",
      durationSeconds: 8,
      quality: "1080p",
      modelId: "seedance-2.0-mini-image-to-video",
    });

    // Verify list on current service
    const list1 = await service.listShots();
    expect(list1).toHaveLength(2);
    const ids = list1.map(s => s.shotId);
    expect(ids).toContain(shot1.shotId);
    expect(ids).toContain(shot2.shotId);

    // Simulate closing and reopening the project (new storage & service instance reading disk)
    const newStorage = new LocalProjectStorage(root);
    const reopenedService = new VideoGenerationService("READ_ONLY", newStorage, snapshot, mockProvider);
    const listReopened = await reopenedService.listShots();
    expect(listReopened).toHaveLength(2);

    const restoredShot2 = listReopened.find(s => s.shotId === shot2.shotId);
    expect(restoredShot2).toBeDefined();
    expect(restoredShot2?.name).toBe("Toma 2");
    expect(restoredShot2?.prompt).toBe("Plano general");
    expect(restoredShot2?.referenceAssetId).toBe("FRAME_02");
    expect(restoredShot2?.aspectRatio).toBe("16:9");
    expect(restoredShot2?.durationSeconds).toBe(8);
    expect(restoredShot2?.quality).toBe("1080p");
    expect(restoredShot2?.modelId).toBe("seedance-2.0-mini-image-to-video");
  });

  it("persists an adaptation link and restores the same project, work, strategy and shot identities", async () => {
    const { root, service, snapshot, mockProvider } = await createFixture("READ_WRITE");
    const adaptationLink = { projectId: "project-fixture-01", workId: "WORK_fixture", strategyId: "AS_fixture_01", workTitle: "Obra sintÃ©tica" };
    const created = await service.createShot({ prompt: "Plano de prueba", referenceAssetId: "FRAME_01", durationSeconds: 4, adaptationLink });
    const disk = JSON.parse(await readFile(path.join(root, ".studio", "video-generation", "shots", `${created.shotId}.json`), "utf8"));
    expect(disk).toMatchObject({ shotId: created.shotId, adaptationLink });
    const reopened = new VideoGenerationService("READ_ONLY", new LocalProjectStorage(root), snapshot, mockProvider);
    expect((await reopened.listShots()).find(shot => shot.shotId === created.shotId)?.adaptationLink).toEqual(adaptationLink);
  });

  it("preserves backward compatibility with legacy shot files lacking extended fields", async () => {
    const { root, service } = await createFixture("READ_WRITE");

    const legacyUuid = "11111111-1111-4111-8111-111111111111";
    const legacyShot = {
      shotId: legacyUuid,
      prompt: "Legacy prompt text",
      referenceAssetId: "FRAME_01",
      referencePath: "assets/frame.png",
      aspectRatio: "16:9",
      durationSeconds: 5,
      label: "EXPERIMENTAL",
      createdAt: new Date().toISOString(),
    };
    const legacyDir = path.join(root, ".studio", "video-generation", "shots");
    await mkdir(legacyDir, { recursive: true });
    await writeFile(
      path.join(legacyDir, `${legacyUuid}.json`),
      JSON.stringify(legacyShot, null, 2),
      "utf8"
    );

    const shots = await service.listShots();
    const retrieved = shots.find(s => s.shotId === legacyUuid);
    expect(retrieved).toBeDefined();
    expect(retrieved?.prompt).toBe("Legacy prompt text");
    expect(retrieved?.referenceAssetId).toBe("FRAME_01");
    expect(retrieved?.aspectRatio).toBe("16:9");
    expect(retrieved?.modelId).toBeUndefined();
    expect(retrieved?.referenceAssetIds).toBeUndefined();
  });

  it("rejects saving a shot over API when session is READ_ONLY with 403 READ_ONLY", async () => {
    const root = await makeFixtureCopy();
    roots.push(root);
    await writeFile(path.join(root, "assets", "sample.png"), png1x1);
    const appData = await mkdtemp(path.join(os.tmpdir(), "vertoria-app-data-"));
    roots.push(appData);
    const token = "test-token";
    const api = new VertoriaApplicationApi({ token, recentProjectsStore: new FileRecentProjectsStore(appData) });
    const openRes = await api.handle({
      method: "POST",
      url: "/api/v1/projects/open",
      headers: { host: "localhost", "x-vertoria-token": token },
      body: { projectRoot: root, mode: "READ_ONLY" },
    });
    const sessionId = (openRes.body as any).data.session_id;

    const res = await api.handle({
      method: "POST",
      url: `/api/v1/projects/${sessionId}/video-generation/shots`,
      headers: { host: "localhost", "x-vertoria-token": token },
      body: {
        name: "Intento en lectura",
        prompt: "Prompt válido",
        referenceAssetId: "CHAR_SAMPLE",
        durationSeconds: 4,
        aspectRatio: "9:16",
      },
    });

    expect(res.statusCode).toBe(403);
    expect((res.body as any).error.code).toBe("READ_ONLY");
    expect((res.body as any).error.message).toContain("modo solo lectura");
    await api.close();
  });

  it("saves shot over API in READ_WRITE mode with complete fields and optional provenance", async () => {
    const root = await makeFixtureCopy();
    roots.push(root);
    await writeFile(path.join(root, "assets", "sample.png"), png1x1);
    const appData = await mkdtemp(path.join(os.tmpdir(), "vertoria-app-data-"));
    roots.push(appData);
    const token = "test-token";
    const api = new VertoriaApplicationApi({ token, recentProjectsStore: new FileRecentProjectsStore(appData) });
    const openRes = await api.handle({
      method: "POST",
      url: "/api/v1/projects/open",
      headers: { host: "localhost", "x-vertoria-token": token },
      body: { projectRoot: root, mode: "READ_WRITE" },
    });
    const sessionId = (openRes.body as any).data.session_id;

    const res = await api.handle({
      method: "POST",
      url: `/api/v1/projects/${sessionId}/video-generation/shots`,
      headers: { host: "localhost", "x-vertoria-token": token },
      body: {
        name: "OP01_FRAME · 9:16",
        prompt: "Primer plano cinematográfico",
        referenceAssetId: "CHAR_SAMPLE",
        durationSeconds: 4,
        aspectRatio: "9:16",
        referenceFiles: [
          { assetId: "CHAR_SAMPLE", path: "assets/sample.png", sha256: "a".repeat(64), provenance: "REGISTERED_PATH" },
        ],
        modelId: "seedance-2.0-mini-image-to-video",
        quality: "720p",
        generateAudio: true,
      },
    });

    expect(res.statusCode).toBe(201);
    const shot = (res.body as any).data;
    expect(shot.shotId).toBeDefined();
    expect(shot.name).toBe("OP01_FRAME · 9:16");
    expect(shot.durationSeconds).toBe(4);
    expect(shot.quality).toBe("720p");
    expect(shot.generateAudio).toBe(true);
    expect(shot.referenceFiles[0].provenance).toBe("REGISTERED_PATH");

    // Verify it is listed
    const listRes = await api.handle({
      method: "GET",
      url: `/api/v1/projects/${sessionId}/video-generation/shots`,
      headers: { host: "localhost", "x-vertoria-token": token },
    });
    expect(listRes.statusCode).toBe(200);
    expect((listRes.body as any).data).toHaveLength(1);
    expect((listRes.body as any).data[0].shotId).toBe(shot.shotId);

    // Verify file on disk
    const savedDiskPath = path.join(root, ".studio", "video-generation", "shots", `${shot.shotId}.json`);
    const diskContent = JSON.parse(await readFile(savedDiskPath, "utf8"));
    expect(diskContent.shotId).toBe(shot.shotId);
    expect(diskContent.name).toBe("OP01_FRAME · 9:16");

    await api.close();
  });

  it("persists a selected narrative origin only when its editorial node belongs to this project", async () => {
    const scratchBase = process.env.VERTORIA_WRITABLE_FIXTURE_ROOT || os.tmpdir();
    const root = await makeFixtureCopy(scratchBase); roots.push(root);
    const sourceRoot = await mkdtemp(path.join(scratchBase, "vertoria-adaptation-shot-source-")); roots.push(sourceRoot);
    const sourcePath = path.join(sourceRoot, "story.txt");
    await writeFile(sourcePath, "Mateo abrio la puerta.\n\nMateo tenia 42 anos.\n\nValdora esperaba.", "utf8");
    await writeFile(path.join(root, "assets", "sample.png"), png1x1);
    let workId = ""; let strategyId = "";
    const prepared = await openLocalProject(root, { mode: "READ_WRITE" });
    try {
      const imported = await prepared.sources.importLocal(sourcePath);
      await prepared.sources.normalize(imported.source.sourceId);
      const discovery = await prepared.discovery.run(prepared.snapshot);
      for (const candidate of discovery.workCandidates) await prepared.discovery.review(candidate.candidateId, "ACCEPTED");
      const entities = await prepared.entities.extract(prepared.snapshot);
      for (const candidate of entities.candidates.filter(item => ["Mateo", "Valdora"].includes(item.nameCandidate))) await prepared.entities.review(candidate.candidateId, "ACCEPTED");
      const facts = await prepared.narrativeCanon.extract(prepared.snapshot);
      const age = facts.factCandidates.find(item => item.predicate === "AGE");
      if (age) await prepared.narrativeCanon.review(age.factCandidateId, "ACCEPT");
      await prepared.projectBible.build(prepared.snapshot, "READ_WRITE");
      const bible = await prepared.projectBible.get(prepared.snapshot);
      workId = bible.bible!.works[0]!.workId;
      const draft = await prepared.adaptationStrategy.create(prepared.snapshot, workId, "READ_WRITE");
      strategyId = draft.strategy!.strategyId;
      expect((await prepared.adaptationStrategy.approve(prepared.snapshot, workId, "READ_WRITE")).effectiveReady).toBe(true);
    } finally { await prepared.close(); }

    const editorialWorkId = randomUUID();
    const otherEditorialWorkId = randomUUID();
    const narrativeNodeId = randomUUID();
    const otherNarrativeNodeId = randomUUID();
    await new WritingEditorialStore(root).update(0, { works: [{ id: editorialWorkId, title: "Manuscrito sintético", order: 0 }, { id: otherEditorialWorkId, title: "Otra obra", order: 1 }], nodes: [{ id: narrativeNodeId, workId: editorialWorkId, parentId: null, kind: "GROUP", title: "Capítulo de prueba", order: 0, unitType: "CHAPTER" }, { id: otherNarrativeNodeId, workId: otherEditorialWorkId, parentId: null, kind: "GROUP", title: "Escena ajena", order: 0, unitType: "SCENE" }] }, new Set());

    const appData = await mkdtemp(path.join(scratchBase, "vertoria-adaptation-shot-api-")); roots.push(appData);
    const token = "test-token";
    const api = new VertoriaApplicationApi({ token, recentProjectsStore: new FileRecentProjectsStore(appData) });
    try {
      const openRes = await api.handle({ method: "POST", url: "/api/v1/projects/open", headers: { host: "localhost", "x-vertoria-token": token }, body: { projectRoot: root, mode: "READ_WRITE" } });
      const sessionId = (openRes.body as any).data.session_id;
      const strategyRes = await api.handle({ method: "GET", url: `/api/v1/projects/${sessionId}/adaptation/strategy?workId=${encodeURIComponent(workId)}`, headers: { host: "localhost", "x-vertoria-token": token } });
      expect((strategyRes.body as any).data.effectiveReady).toBe(true);
      const strategyView = (strategyRes.body as any).data;
      const projectId = strategyView.strategy.projectId;
      const workTitle = strategyView.availableWorks.find((item: any) => item.workId === workId)?.title || "Obra sin tÃ­tulo confirmado";
      const sourceSaved = await api.handle({ method: "PUT", url: `/api/v1/projects/${sessionId}/adaptation/strategy/${encodeURIComponent(workId)}/editorial-source`, headers: { host: "localhost", "x-vertoria-token": token }, body: { editorialWorkId } });
      expect(sourceSaved.statusCode).toBe(200);
      expect((sourceSaved.body as any).data.strategy.editorialWorkId).toBe(editorialWorkId);
      const sourceReloaded = await api.handle({ method: "GET", url: `/api/v1/projects/${sessionId}/adaptation/strategy?workId=${encodeURIComponent(workId)}`, headers: { host: "localhost", "x-vertoria-token": token } });
      expect((sourceReloaded.body as any).data.strategy.editorialWorkId).toBe(editorialWorkId);
      const created = await api.handle({ method: "POST", url: `/api/v1/projects/${sessionId}/video-generation/shots`, headers: { host: "localhost", "x-vertoria-token": token }, body: { name: "Shot manual vinculado", prompt: "Plano de prueba", referenceAssetId: "CHAR_SAMPLE", durationSeconds: 4, aspectRatio: "9:16", adaptationLink: { workId, strategyId, narrativeOriginNodeId: narrativeNodeId } } });
      expect(created.statusCode).toBe(201);
      const shot = (created.body as any).data;
      expect(shot.adaptationLink).toMatchObject({ projectId, workId, strategyId, workTitle, narrativeOrigin: { editorialWorkId, nodeId: narrativeNodeId, label: "Manuscrito sintético / Capítulo de prueba" } });
      const listed = await api.handle({ method: "GET", url: `/api/v1/projects/${sessionId}/video-generation/shots`, headers: { host: "localhost", "x-vertoria-token": token } });
      expect((listed.body as any).data.find((item: any) => item.shotId === shot.shotId).adaptationLink).toEqual(shot.adaptationLink);
      const file = JSON.parse(await readFile(path.join(root, ".studio", "video-generation", "shots", `${shot.shotId}.json`), "utf8"));
      expect(file.adaptationLink).toEqual(shot.adaptationLink);
      const wrongNode = await api.handle({ method: "POST", url: `/api/v1/projects/${sessionId}/video-generation/shots`, headers: { host: "localhost", "x-vertoria-token": token }, body: { name: "Debe rechazarse", prompt: "Plano de prueba", referenceAssetId: "CHAR_SAMPLE", durationSeconds: 4, aspectRatio: "9:16", adaptationLink: { workId, strategyId, narrativeOriginNodeId: randomUUID() } } });
      expect(wrongNode.statusCode).toBe(409);
      expect((wrongNode.body as any).error.code).toBe("NARRATIVE_ORIGIN_NOT_FOUND");
      const foreignWorkNode = await api.handle({ method: "POST", url: `/api/v1/projects/${sessionId}/video-generation/shots`, headers: { host: "localhost", "x-vertoria-token": token }, body: { name: "Debe rechazarse", prompt: "Plano de prueba", referenceAssetId: "CHAR_SAMPLE", durationSeconds: 4, aspectRatio: "9:16", adaptationLink: { workId, strategyId, narrativeOriginNodeId: otherNarrativeNodeId } } });
      expect(foreignWorkNode.statusCode).toBe(409);
      expect((foreignWorkNode.body as any).error.code).toBe("NARRATIVE_ORIGIN_WORK_MISMATCH");
      const incompatibleChange = await api.handle({ method: "PUT", url: `/api/v1/projects/${sessionId}/adaptation/strategy/${encodeURIComponent(workId)}/editorial-source`, headers: { host: "localhost", "x-vertoria-token": token }, body: { editorialWorkId: otherEditorialWorkId } });
      expect(incompatibleChange.statusCode).toBe(409);
      expect((incompatibleChange.body as any).error.code).toBe("EDITORIAL_SOURCE_IN_USE");
      const stale = await api.handle({ method: "POST", url: `/api/v1/projects/${sessionId}/video-generation/shots`, headers: { host: "localhost", "x-vertoria-token": token }, body: { name: "Debe rechazarse", prompt: "Plano de prueba", referenceAssetId: "CHAR_SAMPLE", durationSeconds: 4, aspectRatio: "9:16", adaptationLink: { workId, strategyId: "AS_not_current" } } });
      expect(stale.statusCode).toBe(409);
      expect((stale.body as any).error.code).toBe("ADAPTATION_STRATEGY_NOT_CURRENT");
      const afterReject = await api.handle({ method: "GET", url: `/api/v1/projects/${sessionId}/video-generation/shots`, headers: { host: "localhost", "x-vertoria-token": token } });
      expect((afterReject.body as any).data).toHaveLength(1);
      const preset = await api.handle({ method: "POST", url: `/api/v1/projects/${sessionId}/adaptation/strategy/${encodeURIComponent(workId)}/preset`, headers: { host: "localhost", "x-vertoria-token": token }, body: { fidelity: "STRICT" } });
      expect(preset.statusCode).toBe(200);
      expect((preset.body as any).data.strategy.editorialWorkId).toBe(editorialWorkId);
    } finally { await api.close(); }
  }, 30_000);

  it("returns 400 INVALID_INPUT if body is truly malformed in READ_WRITE mode", async () => {
    const root = await makeFixtureCopy();
    roots.push(root);
    await writeFile(path.join(root, "assets", "sample.png"), png1x1);
    const appData = await mkdtemp(path.join(os.tmpdir(), "vertoria-app-data-"));
    roots.push(appData);
    const token = "test-token";
    const api = new VertoriaApplicationApi({ token, recentProjectsStore: new FileRecentProjectsStore(appData) });
    const openRes = await api.handle({
      method: "POST",
      url: "/api/v1/projects/open",
      headers: { host: "localhost", "x-vertoria-token": token },
      body: { projectRoot: root, mode: "READ_WRITE" },
    });
    const sessionId = (openRes.body as any).data.session_id;

    // modelId: "" (empty string violates min(1))
    const res = await api.handle({
      method: "POST",
      url: `/api/v1/projects/${sessionId}/video-generation/shots`,
      headers: { host: "localhost", "x-vertoria-token": token },
      body: {
        prompt: "Prompt",
        referenceAssetId: "CHAR_SAMPLE",
        durationSeconds: 4,
        aspectRatio: "9:16",
        modelId: "",
      },
    });

    expect(res.statusCode).toBe(400);
    expect((res.body as any).error.code).toBe("INVALID_INPUT");
    expect((res.body as any).error.message).toBe("Request body is invalid");
    await api.close();
  });
});

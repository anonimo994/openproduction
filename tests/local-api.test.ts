import { mkdtempSync } from "node:fs";
import { readFile, symlink, writeFile, mkdtemp, mkdir, rm } from "node:fs/promises";
import { createHash } from "node:crypto";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { VertoriaApplicationApi, type ApiResponse } from "../apps/server/src/application-api.js";
import { createVertoriaServer, isAllowedHostHeader, readNarrativeReasoningProvider, readServerConfig } from "../apps/server/src/server.js";
import { makeFixtureCopy, makeLegacyFixtureCopy, removeFixtureCopy } from "./helpers.js";
import { FileRecentProjectsStore } from "../apps/server/src/recent-projects-store.js";
import { WindowsFolderPickerError } from "../apps/server/src/local-directory-picker.js";
import { existsSync } from "node:fs";
import { createServer as createTcpServer } from "node:net";
import { makeDocx } from "./document-fixtures.js";

const token = "local-api-test-token";
const fixtureRoots: string[] = [];
const apis: VertoriaApplicationApi[] = [];

async function fixture(): Promise<string> {
  const root = await makeFixtureCopy();
  fixtureRoots.push(root);
  return root;
}

function api(filePicker: { pickSourceFile(): Promise<string | null> } = { pickSourceFile: async () => null }, evolinkFetcher?: typeof fetch): VertoriaApplicationApi {
  const appDataDirectory = mkdtempSync(path.join(os.tmpdir(), "vertoria-app-data-"));
  fixtureRoots.push(appDataDirectory);
  const instance = new VertoriaApplicationApi({ token, filePicker, recentProjectsStore: new FileRecentProjectsStore(appDataDirectory), ...(evolinkFetcher ? { evolinkFetcher } : {}) });
  apis.push(instance);
  return instance;
}

function request(instance: VertoriaApplicationApi, method: string, url: string, body?: unknown, auth: boolean | string = true, origin?: string) {
  return instance.handle({
    method,
    url,
    headers: { host: "localhost", ...(typeof auth === "string" ? { "x-vertoria-token": auth } : auth ? { "x-vertoria-token": token } : {}), ...(origin ? { origin } : {}) },
    ...(body === undefined ? {} : { body }),
  });
}

function data<T>(response: ApiResponse): T {
  return (response.body as { data: T }).data;
}

function errorCode(response: ApiResponse): string {
  return (response.body as { error: { code: string } }).error.code;
}

async function open(instance: VertoriaApplicationApi, root: string, mode: "READ_ONLY" | "READ_WRITE" = "READ_WRITE") {
  const response = await request(instance, "POST", "/api/v1/projects/open", { projectRoot: root, mode });
  expect(response.statusCode, JSON.stringify(response.body)).toBe(201);
  const opened = data<{ session_id: string; project_identity: string }>(response);
  expect(opened.project_identity).toBeTruthy();
  return opened.session_id;
}

afterEach(async () => {
  await Promise.all(apis.splice(0).map((instance) => instance.close()));
  await Promise.all(fixtureRoots.splice(0).map(removeFixtureCopy));
});

describe("Vertoria local application API", () => {
  it("inspects project kind without creating project files and rejects unsupported folders", async () => {
    const root = await fixture();
    const instance = api();
    const inspection = await request(instance, "POST", "/api/v1/projects/inspect", { projectRoot: root });
    expect(inspection.statusCode).toBe(200);
    expect(data<{ project_kind: string }>(inspection).project_kind).toBe("NATIVE_VERTORIA");
    expect(existsSync(path.join(root, ".studio", "studio.db"))).toBe(false);
    const unsupported = await mkdtemp(path.join(os.tmpdir(), "vertoria-unsupported-")); fixtureRoots.push(unsupported);
    const rejected = await request(instance, "POST", "/api/v1/projects/inspect", { projectRoot: unsupported });
    expect(rejected.statusCode).toBe(422);
    expect(errorCode(rejected)).toBe("UNSUPPORTED_PROJECT");
    expect(await import("node:fs/promises").then(fs => fs.readdir(unsupported))).toEqual([]);
  });

  it("creates a verified editable legacy copy and opens only the promoted destination writable", async () => {
    const parent = await mkdtemp(path.join(os.tmpdir(), "vertoria-copy-api-")); fixtureRoots.push(parent);
    const source = await makeLegacyFixtureCopy(parent);
    const manifestBefore = await readFile(path.join(source, "project.sds.json"));
    const instance = api();
    const response = await request(instance, "POST", "/api/v1/projects/legacy-copy", { sourceRoot: source, destinationParent: parent, folderName: "Editable Story" });
    expect(response.statusCode).toBe(201);
    expect(data<{ access_mode: string }>(response).access_mode).toBe("READ_WRITE");
    expect(data<{ project: { name: string } }>(response).project.name).toBe("Fixture Narrative");
    expect(await readFile(path.join(source, "project.sds.json"))).toEqual(manifestBefore);
    expect(existsSync(path.join(parent, "Editable Story", ".studio", "studio.db"))).toBe(true);
    expect((await request(instance, "POST", "/api/v1/projects/inspect", { projectRoot: path.join(parent, "Editable Story") })).statusCode).toBe(200);
  });

  it("imports and previews sources only through an authenticated project session", async () => {
    const root = await fixture();
    const inputRoot = await mkdtemp(path.join(os.tmpdir(), "vertoria-source-api-")); fixtureRoots.push(inputRoot);
    const sourcePath = path.join(inputRoot, "CapÃ­tulo 01.md");
    await writeFile(sourcePath, "# CapÃ­tulo 01\nTexto de prueba.");
    const instance = api({ pickSourceFile: async () => sourcePath });
    const session = await open(instance, root, "READ_WRITE");
    const canonBefore = data<{ chapters: unknown[] }>(await request(instance, "GET", `/api/v1/projects/${session}/canon`));
    expect((await request(instance, "GET", `/api/v1/projects/${session}/sources`, undefined, false)).statusCode).toBe(401);
    const picker = await request(instance, "POST", "/api/v1/source-file/pick", {});
    expect(data<{ sourcePath: string | null }>(picker).sourcePath).toBe(sourcePath);
    const imported = await request(instance, "POST", `/api/v1/projects/${session}/sources`, { sourcePath });
    expect(imported.statusCode).toBe(201);
    const result = data<{ status: string; source: { sourceId: string; displayName: string; relativePath: string; sha256: string } }>(imported);
    expect(result.status).toBe("IMPORTED");
    expect(result.source.displayName).toBe("CapÃ­tulo 01.md");
    expect(JSON.stringify(imported.body)).not.toContain(inputRoot);
    const list = await request(instance, "GET", `/api/v1/projects/${session}/sources`);
    expect(data<unknown[]>(list)).toHaveLength(1);
    expect(JSON.stringify(list.body)).not.toContain(inputRoot);
    const preview = await request(instance, "GET", `/api/v1/projects/${session}/sources/${result.source.sourceId}/preview`);
    expect(data(preview)).toMatchObject({ content: "# CapÃ­tulo 01\nTexto de prueba.", truncated: false });
    expect((await request(instance, "GET", `/api/v1/projects/${session}/sources/SRC_not-registered/preview`)).statusCode).toBe(404);
    const duplicate = await request(instance, "POST", `/api/v1/projects/${session}/sources`, { sourcePath });
    expect(duplicate.statusCode).toBe(200);
    expect(data<{ status: string }>(duplicate).status).toBe("ALREADY_IMPORTED");
    expect((await request(instance, "GET", `/api/v1/projects/${session}/sources/..%2F..%2Fproject.sds.json/preview`)).statusCode).toBe(404);
    expect(await readFile(sourcePath, "utf8")).toBe("# CapÃ­tulo 01\nTexto de prueba.");
    const canon = data<{ chapters: unknown[] }>(await request(instance, "GET", `/api/v1/projects/${session}/canon`));
    expect(canon).toEqual(canonBefore);
    await request(instance, "DELETE", `/api/v1/projects/${session}`);
    const readOnlySession = await open(instance, root, "READ_ONLY");
    expect(data<unknown[]>(await request(instance, "GET", `/api/v1/projects/${readOnlySession}/sources`)).length).toBe(1);
    const readOnlyPreview = await request(instance, "GET", `/api/v1/projects/${readOnlySession}/sources/${result.source.sourceId}/preview`);
    expect(data(readOnlyPreview)).toMatchObject({ content: "# CapÃ­tulo 01\nTexto de prueba." });
    expect((await request(instance, "POST", `/api/v1/projects/${readOnlySession}/sources`, { sourcePath })).statusCode).toBe(403);
  });

  it("rejects READ_ONLY imports, invalid sessions, directories and unsupported extensions", async () => {
    const root = await fixture();
    const inputRoot = await mkdtemp(path.join(os.tmpdir(), "vertoria-source-api-check-")); fixtureRoots.push(inputRoot);
    const unsupported = path.join(inputRoot, "chapter.doc"); await writeFile(unsupported, "not doc");
    const folder = path.join(inputRoot, "folder"); await mkdir(folder);
    const instance = api(); const readOnlySession = await open(instance, root, "READ_ONLY");
    expect(data<unknown[]>(await request(instance, "GET", `/api/v1/projects/${readOnlySession}/sources`))).toEqual([]);
    expect(existsSync(path.join(root, "00_SOURCES"))).toBe(false);
    expect((await request(instance, "POST", `/api/v1/projects/${readOnlySession}/sources`, { sourcePath: unsupported })).statusCode).toBe(403);
    expect(errorCode(await request(instance, "POST", "/api/v1/projects/no-session/sources", { sourcePath: unsupported }))).toBe("SESSION_NOT_FOUND");
    const writableSession = await open(instance, root, "READ_WRITE");
    expect(errorCode(await request(instance, "POST", `/api/v1/projects/${writableSession}/sources`, { sourcePath: unsupported }))).toBe("UNSUPPORTED_FILE_TYPE");
    expect(errorCode(await request(instance, "POST", `/api/v1/projects/${writableSession}/sources`, { sourcePath: folder }))).toBe("INVALID_SOURCE_FILE");
  });

  it("serves extracted DOCX preview in READ_ONLY without re-extraction writes", async () => {
    const root = await fixture(); const inputRoot = await mkdtemp(path.join(os.tmpdir(), "vertoria-docx-api-")); fixtureRoots.push(inputRoot);
    const sourcePath = path.join(inputRoot, "JosÃ©.docx"); const original = makeDocx(["JosÃ© MarÃ­a", "CapÃ­tulo de prueba"]); await writeFile(sourcePath, original);
    const instance = api(); const writableSession = await open(instance, root, "READ_WRITE");
    const imported = await request(instance, "POST", `/api/v1/projects/${writableSession}/sources`, { sourcePath });
    expect(imported.statusCode).toBe(201);
    const source = data<{ source: { sourceId: string; extraction: { status: string; extractedTextRelativePath: string } } }>(imported).source;
    expect(source.extraction.status).toBe("READY");
    const before = await readFile(path.join(root, "00_SOURCES", "source-manifest.json"));
    await request(instance, "DELETE", `/api/v1/projects/${writableSession}`);
    const readOnlySession = await open(instance, root, "READ_ONLY");
    expect(data<unknown[]>(await request(instance, "GET", `/api/v1/projects/${readOnlySession}/sources`))).toHaveLength(1);
    expect(data<{ content: string }>(await request(instance, "GET", `/api/v1/projects/${readOnlySession}/sources/${source.sourceId}/preview`)).content).toContain("JosÃ© MarÃ­a");
    expect(await readFile(path.join(root, "00_SOURCES", "source-manifest.json"))).toEqual(before);
    expect(await readFile(path.join(root, ...source.extraction.extractedTextRelativePath.split("/")), "utf8")).toContain("CapÃ­tulo de prueba");
    expect(await readFile(sourcePath)).toEqual(original);
  });

  it("serves public health without a token", async () => {
    const response = await request(api(), "GET", "/health", undefined, false);
    expect(response).toMatchObject({ statusCode: 200, body: { data: { status: "ok" } } });
  });

  it.each([false, "wrong-token"] as const)("rejects a missing or invalid local token", async (providedToken) => {
    const instance = api();
    const response = await request(instance, "POST", "/api/v1/projects/open", {}, providedToken, "http://localhost");
    expect(response.statusCode).toBe(401);
    expect(errorCode(response)).toBe("INVALID_LOCAL_TOKEN");
  });

  it("protects Recent Projects and rejects malformed create requests", async () => {
    const instance = api();
    expect((await request(instance, "GET", "/api/v1/recent-projects", undefined, false)).statusCode).toBe(401);
    expect((await request(instance, "DELETE", "/api/v1/recent-projects/not-found", undefined, false)).statusCode).toBe(401);
    const invalid = await request(instance, "POST", "/api/v1/projects", { displayName: "", parentDirectory: "relative", folderName: ".." });
    expect(invalid.statusCode).toBe(400);
    expect(errorCode(invalid)).toBe("INVALID_INPUT");
  });

  it("rejects non-loopback origins and hosts without wildcard CORS", async () => {
    const instance = api();
    const response = await instance.handle({ method: "GET", url: "/health", headers: { host: "example.com", origin: "https://example.com" } });
    expect(response.statusCode).toBe(403);
    expect(isAllowedHostHeader("127.0.0.1:4780")).toBe(true);
    expect(isAllowedHostHeader("evil.example:4780")).toBe(false);
  });

  it("bootstraps the in-memory token only for the configured local UI origin", async () => {
    const instance = api();
    const allowed = await request(instance, "GET", "/api/v1/bootstrap", undefined, false, "http://127.0.0.1:5173");
    expect(allowed.statusCode).toBe(200);
    expect(data<{ token: string }>(allowed).token).toBe(token);
    const denied = await request(instance, "GET", "/api/v1/bootstrap", undefined, false, "https://attacker.example");
    expect(denied.statusCode).toBe(403);
    const noOrigin = await instance.handle({ method: "GET", url: "/api/v1/bootstrap", headers: { host: "localhost" } });
    expect(noOrigin.statusCode).toBe(403);
  });

  it("opens a READ_ONLY session without creating SQLite", async () => {
    const root = await fixture();
    const instance = api();
    const sessionId = await open(instance, root, "READ_ONLY");
    expect(await import("node:fs/promises").then(({ access }) => access(path.join(root, ".studio", "studio.db")).then(() => true, () => false))).toBe(false);
    const response = await request(instance, "GET", `/api/v1/projects/${sessionId}`);
    expect(data<{ access_mode: string }>(response).access_mode).toBe("READ_ONLY");
    const projectIdentity = data<{ project_identity: string }>(response).project_identity;
    expect(projectIdentity).toBeTruthy();
    await request(instance, "DELETE", `/api/v1/projects/${sessionId}`);
    const reopenedSessionId = await open(instance, root, "READ_ONLY");
    expect(reopenedSessionId).not.toBe(sessionId);
    expect(data<{ project_identity: string }>(await request(instance, "GET", `/api/v1/projects/${reopenedSessionId}`)).project_identity).toBe(projectIdentity);
  });

  it("opens READ_WRITE only for a disposable project", async () => {
    const root = await fixture();
    const instance = api();
    const sessionId = await open(instance, root);
    expect(data<{ access_mode: string }>(await request(instance, "GET", `/api/v1/projects/${sessionId}`)).access_mode).toBe("READ_WRITE");
  });

  it("returns portable project metadata and entity counts", async () => {
    const root = await fixture();
    const instance = api();
    const sessionId = await open(instance, root, "READ_ONLY");
    const response = await request(instance, "GET", `/api/v1/projects/${sessionId}`);
    expect(response.statusCode).toBe(200);
    const summary = data<{ schema_version: string; counts: Record<string, number> }>(response);
    expect(summary.schema_version).toBe("1.0");
    expect(summary.counts).toMatchObject({ active_canon: 1, working_drafts: 1, assets: 2, aliases: 1, voices: 1, episodes: 0, scenes: 0, shots: 0 });
    expect(JSON.stringify(response.body)).not.toContain(root);
  });

  it("returns canon summary without chapter content", async () => {
    const root = await fixture();
    const instance = api();
    const sessionId = await open(instance, root, "READ_ONLY");
    const response = await request(instance, "GET", `/api/v1/projects/${sessionId}/canon`);
    expect(response.statusCode).toBe(200);
    expect(JSON.stringify(response.body)).not.toContain("narrative body");
    expect(data<{ active_canon_count: number; working_draft_count: number }>(response)).toMatchObject({ active_canon_count: 1, working_draft_count: 1 });
  });

  it("reads Markdown canon content only through its manifest entry", async () => {
    const root = await fixture();
    await writeFile(path.join(root, "canon", "CH001.md"), "# Chapter One\n\nNarrative body", "utf8");
    const instance = api();
    const sessionId = await open(instance, root, "READ_ONLY");
    const response = await request(instance, "GET", `/api/v1/projects/${sessionId}/canon/CH001/content`);
    expect(data<{ title: string; content: string }>(response)).toMatchObject({ title: "Chapter One", content: "# Chapter One\n\nNarrative body" });
    expect(JSON.stringify(response.body)).not.toContain(root);
    expect((await request(instance, "GET", `/api/v1/projects/${sessionId}/canon/CH404/content`)).statusCode).toBe(404);
  });

  it("rejects unsupported canon content formats", async () => {
    const root = await fixture();
    const manifestPath = path.join(root, "canon", "manifest.json");
    const manifest = JSON.parse(await readFile(manifestPath, "utf8")) as { chapters: { markdown_path: string }[] };
    manifest.chapters[0]!.markdown_path = "canon/CH001.docx";
    await writeFile(manifestPath, JSON.stringify(manifest), "utf8");
    const instance = api();
    const sessionId = await open(instance, root, "READ_ONLY");
    const response = await request(instance, "GET", `/api/v1/projects/${sessionId}/canon/CH001/content`);
    expect(response.statusCode).toBe(415);
    expect(errorCode(response)).toBe("UNSUPPORTED_MEDIA_TYPE");
  });

  it("lists assets without project-root leakage", async () => {
    const root = await fixture();
    const instance = api();
    const sessionId = await open(instance, root, "READ_ONLY");
    const response = await request(instance, "GET", `/api/v1/projects/${sessionId}/assets`);
    expect(data<unknown[]>(response)).toHaveLength(2);
    expect(JSON.stringify(response.body)).not.toContain(root);
  });

  it("resolves an exact alias to its canonical asset", async () => {
    const root = await fixture();
    const instance = api();
    const sessionId = await open(instance, root, "READ_ONLY");
    const response = await request(instance, "GET", `/api/v1/projects/${sessionId}/assets/SAMPLE_HERO`);
    expect(response.statusCode).toBe(200);
    expect(data<{ assetId: string; resolved_from_alias: string }>(response)).toMatchObject({ assetId: "CHAR_SAMPLE", resolved_from_alias: "SAMPLE_HERO" });
  });

  it("serves canonical visual media for an ID or alias without exposing the project root", async () => {
    const root = await fixture();
    const png = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
    await writeFile(path.join(root, "assets", "sample.png"), png);
    const instance = api();
    const sessionId = await open(instance, root, "READ_ONLY");
    for (const identifier of ["CHAR_SAMPLE", "SAMPLE_HERO"]) {
      const response = await request(instance, "GET", `/api/v1/projects/${sessionId}/assets/${identifier}/preview`);
      expect(response).toMatchObject({ statusCode: 200, contentType: "image/png", bytes: png });
      expect(JSON.stringify(response.body)).not.toContain(root);
    }
    const unknown = await request(instance, "GET", `/api/v1/projects/${sessionId}/assets/UNKNOWN/preview`);
    expect(unknown.statusCode).toBe(404);
    await writeFile(path.join(root, "assets", "sample.png"), "not a png");
    const unsupported = await request(instance, "GET", `/api/v1/projects/${sessionId}/assets/CHAR_SAMPLE/preview`);
    expect(unsupported.statusCode).toBe(415);
    expect(errorCode(unsupported)).toBe("UNSUPPORTED_MEDIA_TYPE");
  });

  it("recovers a moved asset preview only by a unique registered source hash", async () => {
    const root = await fixture();
    const png = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
    const digest = createHash("sha256").update(png).digest("hex");
    await writeFile(path.join(root, "assets", "renamed-original.png"), png);
    const registryPath = path.join(root, "assets", "registry.json");
    const registry = JSON.parse(await readFile(registryPath, "utf8")) as { assets: { local_path: string; source_hash: Record<string, string> }[] };
    registry.assets[0]!.local_path = "assets/original-moved.png";
    registry.assets[0]!.source_hash = { "assets/original-moved.png": digest };
    await writeFile(registryPath, JSON.stringify(registry), "utf8");
    const instance = api();
    const sessionId = await open(instance, root, "READ_ONLY");
    const preview = await request(instance, "GET", `/api/v1/projects/${sessionId}/assets/CHAR_SAMPLE/preview`);
    expect(preview).toMatchObject({ statusCode: 200, contentType: "image/png", bytes: png });

    await writeFile(path.join(root, "assets", "duplicate-original.png"), png);
    const ambiguitySessionId = await open(instance, root, "READ_ONLY");
    const ambiguous = await request(instance, "GET", `/api/v1/projects/${ambiguitySessionId}/assets/CHAR_SAMPLE/preview`);
    expect(ambiguous.statusCode).toBe(409);
    expect(errorCode(ambiguous)).toBe("MEDIA_HASH_AMBIGUOUS");
  });

  it("serves recovered historical previews only when the current file matches the migration inventory", async () => {
    const root = await fixture();
    const png = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
    const digest = createHash("sha256").update(png).digest("hex");
    await mkdir(path.join(root, "opening"), { recursive: true });
    await mkdir(path.join(root, "00_MIGRACION", "AUDIT", "01_inventory"), { recursive: true });
    await mkdir(path.join(root, "00_MIGRACION", "AUDIT", "02_assets"), { recursive: true });
    await writeFile(path.join(root, "opening", "OP02_FRAME.png"), png);
    const manifestPath = path.join(root, "project.sds.json");
    const manifest = JSON.parse(await readFile(manifestPath, "utf8")) as Record<string, unknown>;
    manifest.migration_source = "00_MIGRACION/AUDIT";
    await writeFile(manifestPath, JSON.stringify(manifest), "utf8");
    const registryPath = path.join(root, "assets", "registry.json");
    const registry = JSON.parse(await readFile(registryPath, "utf8")) as { assets: { asset_id: string; display_name: string; canonical_status: string; aliases: string[] }[] };
    registry.assets[0]!.asset_id = "OP02_FRAME";
    registry.assets[0]!.display_name = "Opening frame";
    registry.assets[0]!.canonical_status = "HISTORICAL";
    registry.assets[0]!.aliases = ["Opening alias"];
    await writeFile(registryPath, JSON.stringify(registry), "utf8");
    await writeFile(path.join(root, "00_MIGRACION", "AUDIT", "02_assets", "dreamina-local-map.json"), JSON.stringify({ records: [{ dreamina_id: "OP02_FRAME", local_id: "OP02_FRAME", local_file: "legacy/OP02_FRAME.png", match_type: "LIKELY_MATCH", file_role: "MAIN_IMAGE" }] }), "utf8");
    const inventory = ["origin,local_file,a2,a3,a4,a5,sha256,mime", `LOCAL,legacy/OP02_FRAME.png,,,,,${digest},image/png,,,,,,,,,OP02_FRAME`].join("\n");
    await writeFile(path.join(root, "00_MIGRACION", "AUDIT", "01_inventory", "inventory.csv"), inventory, "utf8");
    const instance = api();
    const sessionId = await open(instance, root, "READ_ONLY");
    const list = await request(instance, "GET", `/api/v1/projects/${sessionId}/recovered-visuals`);
    expect(list.statusCode).toBe(200);
    expect(data<{ assetId: string; displayName: string; status: string; available: boolean; aliases: string[] }[]>(list)).toMatchObject([{ assetId: "OP02_FRAME", displayName: "Opening frame", status: "HISTORICAL", available: true, aliases: ["Opening alias"] }]);
    const preview = await request(instance, "GET", `/api/v1/projects/${sessionId}/recovered-visuals/OP02_FRAME/preview`);
    expect(preview).toMatchObject({ statusCode: 200, contentType: "image/png", bytes: png });
    expect(JSON.stringify(preview.body)).not.toContain(root);
    await writeFile(path.join(root, "opening", "OP02_FRAME.png"), "tampered image");
    const unavailable = await request(instance, "GET", `/api/v1/projects/${sessionId}/recovered-visuals/OP02_FRAME/preview`);
    expect(unavailable.statusCode).toBe(409);
    expect(errorCode(unavailable)).toBe("MEDIA_INTEGRITY_FAILED");
  });

  it("recovers Dreamina-only historical assets from their declared archive paths without joining identities", async () => {
    const root = await fixture();
    const brokenBytes = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 1]);
    // The migration inventory labels this .png source as image/png, but the
    // preserved bytes identify as JPEG. The endpoint must report actual MIME.
    const setBytes = Buffer.from([255, 216, 255, 224, 0, 16, 74, 70, 73, 70]);
    const brokenHash = createHash("sha256").update(brokenBytes).digest("hex");
    const setHash = createHash("sha256").update(setBytes).digest("hex");
    const archiveBase = path.join(root, "archive", "MIGRATION_SOURCES", "DREAMINA_2026-10-07", "LIBRARY_RAW");
    await mkdir(path.join(archiveBase, "PROP_CAM_BROKEN"), { recursive: true });
    await mkdir(path.join(archiveBase, "PROP_CAM_SET"), { recursive: true });
    const brokenPath = path.join(archiveBase, "PROP_CAM_BROKEN", "main_image.png");
    const setPath = path.join(archiveBase, "PROP_CAM_SET", "main_image.png");
    await writeFile(brokenPath, brokenBytes);
    await writeFile(setPath, setBytes);

    const manifestPath = path.join(root, "project.sds.json");
    const manifest = JSON.parse(await readFile(manifestPath, "utf8")) as Record<string, unknown>;
    manifest.migration_source = "00_MIGRACION/AUDIT";
    manifest.archive_root = "archive";
    await writeFile(manifestPath, JSON.stringify(manifest), "utf8");
    const registryPath = path.join(root, "assets", "registry.json");
    const registry = JSON.parse(await readFile(registryPath, "utf8")) as { assets: Record<string, unknown>[] };
    registry.assets = [
      { asset_id: "PROP_CAM_BROKEN", display_name: "PROP CAM BROKEN", type: "PROP", canonical_status: "HISTORICAL", local_path: "", aliases: [], forms: [], variants: [], references: ["00_MIGRACION/DREAMINA_SNAPSHOT/LIBRARY_RAW/PROP_CAM_BROKEN/main_image.png"], provider_provenance: [], source_hash: {} },
      { asset_id: "PROP_CAM_SET", display_name: "PROP CAM SET", type: "PROP", canonical_status: "HISTORICAL", local_path: "", aliases: [], forms: [], variants: [], references: ["00_MIGRACION/DREAMINA_SNAPSHOT/LIBRARY_RAW/PROP_CAM_SET/main_image.png"], provider_provenance: [], source_hash: {} },
      { asset_id: "PROP_CAMARA_ROTA", display_name: "PROP CAMARA ROTA", type: "PROP", canonical_status: "ACTIVE_REFERENCE", local_path: "assets/camera.jpg", aliases: [], forms: [], variants: [], references: [], provider_provenance: [], source_hash: {} },
      { asset_id: "PROP_CAMARAS", display_name: "PROP CAMARAS", type: "PROP", canonical_status: "ACTIVE_REFERENCE", local_path: "assets/cameras.jpg", aliases: [], forms: [], variants: [], references: [], provider_provenance: [], source_hash: {} },
    ];
    await writeFile(registryPath, JSON.stringify(registry), "utf8");
    await mkdir(path.join(root, "00_MIGRACION", "AUDIT", "01_inventory"), { recursive: true });
    await mkdir(path.join(root, "00_MIGRACION", "AUDIT", "02_assets"), { recursive: true });
    const inventoryHeader = "source,relative_path,filename,extension,size,modified_at,sha256,mime,dimensions,duration,inferred_category,inferred_asset_id,identifier_type,canonical_asset_id,aliases,provider_reference_id,production_media_id,readability,display_name,asset_classification,human_decision";
    const dreaminaRows = [
      `DREAMINA,00_MIGRACION/DREAMINA_SNAPSHOT/LIBRARY_RAW/PROP_CAM_BROKEN/main_image.png,main_image.png,png,9,,${brokenHash},image/png,,,DREAMINA_ASSET,PROP_CAM_BROKEN,ASSET_ID,PROP_CAM_BROKEN,,PROP_CAM_BROKEN,,READABLE,,,`,
      `DREAMINA,00_MIGRACION/DREAMINA_SNAPSHOT/LIBRARY_RAW/PROP_CAM_SET/main_image.png,main_image.png,png,9,,${setHash},image/png,,,DREAMINA_ASSET,PROP_CAM_SET,ASSET_ID,PROP_CAM_SET,,PROP_CAM_SET,,READABLE,,,`,
    ];
    await writeFile(path.join(root, "00_MIGRACION", "AUDIT", "01_inventory", "inventory.csv"), [inventoryHeader, ...dreaminaRows].join("\n"), "utf8");
    await writeFile(path.join(root, "00_MIGRACION", "AUDIT", "02_assets", "dreamina-local-map.json"), JSON.stringify({ records: [
      { dreamina_id: "PROP_CAM_BROKEN", dreamina_file: "00_MIGRACION/DREAMINA_SNAPSHOT/LIBRARY_RAW/PROP_CAM_BROKEN/main_image.png", local_id: "", match_type: "DREAMINA_ONLY", file_role: "MAIN_IMAGE" },
      { dreamina_id: "PROP_CAM_SET", dreamina_file: "00_MIGRACION/DREAMINA_SNAPSHOT/LIBRARY_RAW/PROP_CAM_SET/main_image.png", local_id: "", match_type: "DREAMINA_ONLY", file_role: "MAIN_IMAGE" },
    ] }), "utf8");

    const instance = api();
    const sessionId = await open(instance, root, "READ_ONLY");
    const listed = data<{ assetId: string; status: string; path: string }[]>(await request(instance, "GET", `/api/v1/projects/${sessionId}/recovered-visuals`));
    expect(listed.map(({ assetId, status }) => [assetId, status])).toEqual([["PROP_CAM_BROKEN", "HISTORICAL"], ["PROP_CAM_SET", "HISTORICAL"]]);
    expect(listed.map((item) => item.path)).toEqual([
      "archive/MIGRATION_SOURCES/DREAMINA_2026-10-07/LIBRARY_RAW/PROP_CAM_BROKEN/main_image.png",
      "archive/MIGRATION_SOURCES/DREAMINA_2026-10-07/LIBRARY_RAW/PROP_CAM_SET/main_image.png",
    ]);
    const broken = await request(instance, "GET", `/api/v1/projects/${sessionId}/recovered-visuals/PROP_CAM_BROKEN/preview`);
    const set = await request(instance, "GET", `/api/v1/projects/${sessionId}/recovered-visuals/PROP_CAM_SET/preview`);
    expect(broken).toMatchObject({ statusCode: 200, contentType: "image/png", bytes: brokenBytes });
    expect(set).toMatchObject({ statusCode: 200, contentType: "image/jpeg", bytes: setBytes });
    expect(JSON.stringify([broken.body, set.body])).not.toContain(root);

    await writeFile(brokenPath, setBytes);
    const integrityFailure = await request(instance, "GET", `/api/v1/projects/${sessionId}/recovered-visuals/PROP_CAM_BROKEN/preview`);
    expect(integrityFailure.statusCode).toBe(409);
    expect(errorCode(integrityFailure)).toBe("MEDIA_INTEGRITY_FAILED");
    await rm(setPath);
    expect((await request(instance, "GET", `/api/v1/projects/${sessionId}/recovered-visuals/PROP_CAM_SET/preview`)).statusCode).toBe(404);
    const currentAssets = data<{ assetId: string; canonicalStatus: string }[]>(await request(instance, "GET", `/api/v1/projects/${sessionId}/assets`));
    expect(currentAssets.map(({ assetId, canonicalStatus }) => [assetId, canonicalStatus])).toEqual([
      ["PROP_CAMARAS", "ACTIVE_REFERENCE"], ["PROP_CAMARA_ROTA", "ACTIVE_REFERENCE"],
      ["PROP_CAM_BROKEN", "HISTORICAL"], ["PROP_CAM_SET", "HISTORICAL"],
    ]);

    const external = await mkdtemp(path.join(os.tmpdir(), "vertoria-archive-escape-"));
    fixtureRoots.push(external);
    await mkdir(path.join(external, "LIBRARY_RAW", "PROP_CAM_SET"), { recursive: true });
    await writeFile(path.join(external, "LIBRARY_RAW", "PROP_CAM_SET", "main_image.png"), setBytes);
    try { await symlink(external, path.join(root, "archive", "MIGRATION_SOURCES", "DREAMINA_OUTSIDE"), "junction"); }
    catch { return; }
    const escapeApi = api();
    const escapeSessionId = await open(escapeApi, root, "READ_ONLY");
    expect((await request(escapeApi, "GET", `/api/v1/projects/${escapeSessionId}/recovered-visuals/PROP_CAM_SET/preview`)).statusCode).toBe(404);
  });

  it("serves authenticated image and voice bytes over HTTP with media MIME headers", async () => {
    const root = await fixture();
    const png = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
    const wav = Buffer.alloc(12);
    wav.write("RIFF", 0, "ascii"); wav.write("WAVE", 8, "ascii");
    await writeFile(path.join(root, "assets", "sample.png"), png);
    await writeFile(path.join(root, "05_AUDIO", "VOICES", "VOICE_SAMPLE.wav"), wav);
    const instance = api();
    const sessionId = await open(instance, root, "READ_ONLY");
    const app = createVertoriaServer({ host: "127.0.0.1", port: 0, api: instance });
    await app.listen();
    try {
      const address = app.server.address();
      if (!address || typeof address === "string") throw new Error("Expected TCP listener");
      const base = `http://127.0.0.1:${address.port}`;
      const previewPath = `/api/v1/projects/${sessionId}/assets/SAMPLE_HERO/preview`;
      const denied = await fetch(base + previewPath);
      expect(denied.status).toBe(401);
      expect(await denied.json()).toMatchObject({ error: { code: "INVALID_LOCAL_TOKEN" } });

      const preview = await fetch(base + previewPath, { headers: { "X-Vertoria-Token": token } });
      expect(preview.status).toBe(200);
      expect(preview.headers.get("content-type")).toBe("image/png");
      expect(Buffer.from(await preview.arrayBuffer())).toEqual(png);

      const audio = await fetch(`${base}/api/v1/projects/${sessionId}/voices/VOICE_SAMPLE/audio`, { headers: { "X-Vertoria-Token": token } });
      expect(audio.status).toBe(200);
      expect(audio.headers.get("content-type")).toBe("audio/wav");
      expect(Buffer.from(await audio.arrayBuffer())).toEqual(wav);
    } finally {
      await app.close();
    }
  });

  it("rejects media symlink references that resolve outside the project root", async () => {
    const root = await fixture();
    const external = await import("node:fs/promises").then(({ mkdtemp }) => mkdtemp(path.join(os.tmpdir(), "vertoria-outside-")));
    fixtureRoots.push(external);
    await writeFile(path.join(external, "outside.png"), Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
    try { await symlink(external, path.join(root, "linked"), "junction"); }
    catch { return; }
    const registryPath = path.join(root, "assets", "registry.json");
    const registry = JSON.parse(await readFile(registryPath, "utf8")) as { assets: { asset_id: string; local_path?: string }[] };
    registry.assets.find((asset) => asset.asset_id === "CHAR_SAMPLE")!.local_path = "linked/outside.png";
    await writeFile(registryPath, JSON.stringify(registry), "utf8");
    const instance = api();
    const sessionId = await open(instance, root, "READ_ONLY");
    const response = await request(instance, "GET", `/api/v1/projects/${sessionId}/assets/CHAR_SAMPLE/preview`);
    expect(response.statusCode).toBe(422);
    expect(JSON.stringify(response.body)).not.toContain(external);
  });

  it("lists voices and resolves a voice by canonical ID", async () => {
    const root = await fixture();
    const instance = api();
    const sessionId = await open(instance, root, "READ_ONLY");
    expect(data<unknown[]>(await request(instance, "GET", `/api/v1/projects/${sessionId}/voices`))).toHaveLength(1);
    expect(data<{ assetId: string; scope: string }>(await request(instance, "GET", `/api/v1/projects/${sessionId}/voices/VOICE_SAMPLE`))).toMatchObject({ assetId: "VOICE_SAMPLE", scope: "FORM_HUMAN" });
  });

  it("serves a registered voice recording and rejects unknown voice IDs", async () => {
    const root = await fixture();
    const wav = Buffer.alloc(12);
    wav.write("RIFF", 0, "ascii"); wav.write("WAVE", 8, "ascii");
    await writeFile(path.join(root, "05_AUDIO", "VOICES", "VOICE_SAMPLE.wav"), wav);
    const instance = api();
    const sessionId = await open(instance, root, "READ_ONLY");
    const response = await request(instance, "GET", `/api/v1/projects/${sessionId}/voices/VOICE_SAMPLE/audio`);
    expect(response).toMatchObject({ statusCode: 200, contentType: "audio/wav", bytes: wav });
    const unknown = await request(instance, "GET", `/api/v1/projects/${sessionId}/voices/UNKNOWN/audio`);
    expect(unknown.statusCode).toBe(404);
  });

  it("returns a native directory selection only through the authenticated picker boundary", async () => {
    const selectedPath = "C:\\fixtures\\sample";
    const instance = new VertoriaApplicationApi({ token, directoryPicker: { pickProjectDirectory: async () => selectedPath } });
    apis.push(instance);
    expect(data<{ projectRoot: string }>(await request(instance, "POST", "/api/v1/project-directory/pick", {}))).toEqual({ projectRoot: selectedPath });
    expect((await request(instance, "POST", "/api/v1/project-directory/pick", {}, false)).statusCode).toBe(401);
  });

  it("turns a GUI-helper failure into a controlled API error without exposing diagnostics", async () => {
    const instance = new VertoriaApplicationApi({ token, directoryPicker: { pickProjectDirectory: async () => { throw new WindowsFolderPickerError("NATIVE_DIALOG_FAILED", "private helper detail"); } } });
    apis.push(instance);
    const response = await request(instance, "POST", "/api/v1/project-directory/pick", {});
    expect(response).toMatchObject({ statusCode: 500, body: { error: { code: "UNEXPECTED_ERROR", message: "An unexpected server error occurred" } } });
    expect(JSON.stringify(response.body)).not.toContain("private helper detail");
  });

  it("reports contradictory alias mappings as ERROR and benign duplicate sources only once", async () => {
    const root = await fixture();
    const registryPath = path.join(root, "assets", "registry.json");
    const registry = JSON.parse(await readFile(registryPath, "utf8")) as { assets: { aliases?: string[] }[] };
    registry.assets[1]!.aliases = ["SAMPLE_HERO"];
    await writeFile(registryPath, JSON.stringify(registry), "utf8");
    const instance = api();
    const sessionId = await open(instance, root, "READ_ONLY");
    const warnings = data<{ warnings: { code: string; severity: string }[] }>(await request(instance, "GET", `/api/v1/projects/${sessionId}`)).warnings;
    expect(warnings.find((warning) => warning.code === "ALIAS_CONFLICT")).toMatchObject({ severity: "ERROR" });
    expect(warnings.some((warning) => warning.code === "DUPLICATE_ALIAS_SOURCE")).toBe(false);
  });

  it("does not treat encoded path traversal as a file lookup", async () => {
    const root = await fixture();
    const instance = api();
    const sessionId = await open(instance, root, "READ_ONLY");
    const response = await request(instance, "GET", `/api/v1/projects/${sessionId}/assets/${encodeURIComponent("../../outside.png")}/preview`);
    expect(response.statusCode).toBe(404);
    expect(JSON.stringify(response.body)).not.toContain(root);
  });

  it("creates and reads an Episode", async () => {
    const root = await fixture();
    const instance = api();
    const sessionId = await open(instance, root);
    const created = await request(instance, "POST", `/api/v1/projects/${sessionId}/episodes`, { code: "EP001", title: "Pilot" });
    expect(created.statusCode).toBe(201);
    expect(data<{ code: string; version: number }>(created)).toMatchObject({ code: "EP001", version: 1 });
    expect(data<unknown[]>(await request(instance, "GET", `/api/v1/projects/${sessionId}/episodes`))).toHaveLength(1);
    expect((await request(instance, "GET", `/api/v1/projects/${sessionId}/episodes/EP001`)).statusCode).toBe(200);
  });

  it("updates an Episode using expectedVersion", async () => {
    const root = await fixture();
    const instance = api();
    const sessionId = await open(instance, root);
    await request(instance, "POST", `/api/v1/projects/${sessionId}/episodes`, { code: "EP001", title: "Pilot" });
    const response = await request(instance, "PATCH", `/api/v1/projects/${sessionId}/episodes/EP001`, { expectedVersion: 1, patch: { title: "Revised" } });
    expect(data<{ title: string; version: number }>(response)).toMatchObject({ title: "Revised", version: 2 });
  });

  it("maps stale Episode updates to HTTP 409", async () => {
    const root = await fixture();
    const instance = api();
    const sessionId = await open(instance, root);
    await request(instance, "POST", `/api/v1/projects/${sessionId}/episodes`, { code: "EP001" });
    const authoritativePath = path.join(root, "episodes", "EP001", "episode.json");
    const before = await readFile(authoritativePath, "utf8");
    const response = await request(instance, "PATCH", `/api/v1/projects/${sessionId}/episodes/EP001`, { expectedVersion: 9, patch: { title: "Stale" } });
    expect(response.statusCode).toBe(409);
    expect(errorCode(response)).toBe("VERSION_CONFLICT");
    expect(await readFile(authoritativePath, "utf8")).toBe(before);
  });

  it("creates and lists a Scene under its Episode", async () => {
    const root = await fixture();
    const instance = api();
    const sessionId = await open(instance, root);
    const episode = data<{ id: string }>(await request(instance, "POST", `/api/v1/projects/${sessionId}/episodes`, { code: "EP001" }));
    const scene = await request(instance, "POST", `/api/v1/projects/${sessionId}/episodes/${episode.id}/scenes`, { code: "SC001", order: 0 });
    expect(scene.statusCode).toBe(201);
    expect(data<{ code: string; episodeId: string }>(scene)).toMatchObject({ code: "SC001", episodeId: episode.id });
    expect(data<unknown[]>(await request(instance, "GET", `/api/v1/projects/${sessionId}/episodes/${episode.id}/scenes`))).toHaveLength(1);
  });

  it("rejects a Scene with an invalid parent", async () => {
    const root = await fixture();
    const instance = api();
    const sessionId = await open(instance, root);
    const response = await request(instance, "POST", `/api/v1/projects/${sessionId}/episodes/MISSING/scenes`, { code: "SC001", order: 0 });
    expect(response.statusCode).toBe(404);
    expect(errorCode(response)).toBe("ENTITY_NOT_FOUND");
  });

  it("creates and queries a Shot", async () => {
    const root = await fixture();
    const instance = api();
    const sessionId = await open(instance, root);
    const episode = data<{ id: string }>(await request(instance, "POST", `/api/v1/projects/${sessionId}/episodes`, { code: "EP001" }));
    const scene = data<{ id: string }>(await request(instance, "POST", `/api/v1/projects/${sessionId}/episodes/${episode.id}/scenes`, { code: "SC001", order: 0 }));
    const shot = await request(instance, "POST", `/api/v1/projects/${sessionId}/scenes/${scene.id}/shots`, { code: "SH001", description: "Opening shot", order: 0, durationMs: 1200 });
    expect(shot.statusCode).toBe(201);
    const shotData = data<{ id: string; sceneId: string; durationMs: number }>(shot);
    expect(shotData).toMatchObject({ sceneId: scene.id, durationMs: 1200 });
    expect((await request(instance, "GET", `/api/v1/projects/${sessionId}/shots/${shotData.id}`)).statusCode).toBe(200);
    expect(data<unknown[]>(await request(instance, "GET", `/api/v1/projects/${sessionId}/scenes/${scene.id}/shots`))).toHaveLength(1);
  });

  it("updates a Scene and Shot using optimistic versions", async () => {
    const root = await fixture();
    const instance = api();
    const sessionId = await open(instance, root);
    const episode = data<{ id: string }>(await request(instance, "POST", `/api/v1/projects/${sessionId}/episodes`, { code: "EP001" }));
    const scene = data<{ id: string }>(await request(instance, "POST", `/api/v1/projects/${sessionId}/episodes/${episode.id}/scenes`, { code: "SC001", order: 0 }));
    const shot = data<{ id: string }>(await request(instance, "POST", `/api/v1/projects/${sessionId}/scenes/${scene.id}/shots`, { code: "SH001", description: "First", order: 0 }));
    expect(data<{ order: number; version: number }>(await request(instance, "PATCH", `/api/v1/projects/${sessionId}/scenes/${scene.id}`, { expectedVersion: 1, patch: { order: 1 } }))).toMatchObject({ order: 1, version: 2 });
    expect(data<{ description: string; version: number }>(await request(instance, "PATCH", `/api/v1/projects/${sessionId}/shots/${shot.id}`, { expectedVersion: 1, patch: { description: "Changed" } }))).toMatchObject({ description: "Changed", version: 2 });
  });

  it("prepares a manual experimental shot and plays the explicitly simulated MP4 fixture without calling a live provider", async () => {
    const root = await fixture();
    await writeFile(path.join(root, "assets", "sample.png"), Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+nmZsAAAAASUVORK5CYII=", "base64"));
    const canonBefore = await readFile(path.join(root, "canon", "manifest.json"));
    const registryBefore = await readFile(path.join(root, "assets", "registry.json"));
    const instance = api();
    const sessionId = await open(instance, root);
    const prepared = await request(instance, "POST", `/api/v1/projects/${sessionId}/video-generation/shots`, {
      prompt: "Movimiento de cÃ¡mara lento hacia la referencia.", referenceAssetId: "CHAR_SAMPLE", durationSeconds: null,
    });
    expect(prepared.statusCode).toBe(201);
    const shot = data<{ shotId: string; label: string; aspectRatio: string }>(prepared);
    expect(shot).toMatchObject({ label: "EXPERIMENTAL", aspectRatio: "9:16" });
    expect(JSON.stringify(prepared.body)).not.toContain(root);
    const horizontalResult = await request(instance, "POST", `/api/v1/projects/${sessionId}/video-generation/shots`, {
      prompt: "Horizontal fixture shot.", referenceAssetId: "CHAR_SAMPLE", durationSeconds: null, aspectRatio: "16:9",
    });
    expect(data<{ shotId: string; aspectRatio: string }>(horizontalResult)).toMatchObject({ aspectRatio: "16:9" });
    const savedShots = data<{ aspectRatio: string }[]>(await request(instance, "GET", `/api/v1/projects/${sessionId}/video-generation/shots`));
    expect(savedShots.map((item) => item.aspectRatio).sort()).toEqual(["16:9", "9:16"]);

    const simulated = await request(instance, "POST", `/api/v1/projects/${sessionId}/video-generation/shots/${shot.shotId}/simulate`, {});
    expect(simulated.statusCode).toBe(201);
    const job = data<{ jobId: string; status: string; executionKind: string; outputLocation: string }>(simulated);
    expect(job).toMatchObject({ status: "SUCCEEDED", executionKind: "SIMULATION", outputLocation: `.studio/video-generation/results/${job.jobId}.mp4` });
    expect(data<unknown[]>(await request(instance, "GET", `/api/v1/projects/${sessionId}/video-generation/jobs`))).toHaveLength(1);
    expect(data(await request(instance, "GET", `/api/v1/projects/${sessionId}/video-generation/jobs/${job.jobId}`))).toMatchObject({ jobId: job.jobId, status: "SUCCEEDED" });
    const result = await request(instance, "GET", `/api/v1/projects/${sessionId}/video-generation/jobs/${job.jobId}/result`);
    expect(result.statusCode).toBe(200);
    expect(result.contentType).toBe("video/mp4");
    expect(String.fromCharCode(...(result.bytes ?? []).slice(4, 8))).toBe("ftyp");
    expect(await readFile(path.join(root, "canon", "manifest.json"))).toEqual(canonBefore);
    expect(await readFile(path.join(root, "assets", "registry.json"))).toEqual(registryBefore);
  });

  it("quotes a draft preflight from public pricing without creating a shot, job, or submit-capable estimate", async () => {
    const root = await fixture();
    await writeFile(path.join(root, "assets", "sample.png"), Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+nmZsAAAAASUVORK5CYII=", "base64"));
    const canonBefore = await readFile(path.join(root, "canon", "manifest.json"));
    const registryBefore = await readFile(path.join(root, "assets", "registry.json"));
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(new Response(JSON.stringify({
      meta: { pricing_version: "preflight-test", fresh_until: new Date(Date.now() + 60_000).toISOString() },
      models: [{ model_id: "seedance-2.0-mini-image-to-video", components: [{ unit: "output_second", rate: { usd: "0.04" }, minimum_charge: { usd: "0.07" }, billing_rule: "per_second" }], parameters: [{ name: "duration", default: 4, minimum: "1", maximum: "15" }] }],
    }), { status: 200, headers: { "content-type": "application/json" } }));
    const instance = api(undefined, fetcher);
    const sessionId = await open(instance, root, "READ_ONLY");
    const response = await request(instance, "POST", `/api/v1/projects/${sessionId}/video-generation/preflight-estimate`, {
      prompt: "Movimiento de cámara suave.", modelId: "seedance-2.0-mini-image-to-video",
      parameters: { duration: 4, quality: "480p", aspectRatio: "9:16", generateAudio: true }, referenceAssetIds: ["CHAR_SAMPLE"],
    });
    expect(response.statusCode).toBe(200);
    expect(data<{ estimate: { estimatedCostUsd: number; pricingScope: string; estimateId?: string }; referenceKinds: string[] }>(response)).toMatchObject({ estimate: { estimatedCostUsd: 0.16, pricingScope: "public_default" }, referenceKinds: ["image"] });
    expect(data<{ estimate: { estimateId?: string } }>(response).estimate.estimateId).toBeUndefined();
    expect(fetcher).toHaveBeenCalledTimes(1);
    const [pricingUrl, requestOptions] = fetcher.mock.calls[0]!;
    expect(String(pricingUrl)).toContain("pricing-rules?model_id=seedance-2.0-mini-image-to-video");
    expect(requestOptions?.method).toBeUndefined();
    expect(JSON.stringify(requestOptions)).not.toContain("Movimiento de cámara");
    expect(JSON.stringify(requestOptions)).not.toContain("sample.png");
    expect(await request(instance, "GET", `/api/v1/projects/${sessionId}/video-generation/shots`).then(data<unknown[]>)).toEqual([]);
    expect(await request(instance, "GET", `/api/v1/projects/${sessionId}/video-generation/jobs`).then(data<unknown[]>)).toEqual([]);
    expect(await readFile(path.join(root, "canon", "manifest.json"))).toEqual(canonBefore);
    expect(await readFile(path.join(root, "assets", "registry.json"))).toEqual(registryBefore);
    const rejectedHistorical = await request(instance, "POST", `/api/v1/projects/${sessionId}/video-generation/preflight-estimate`, {
      prompt: "No debe cotizarse.", modelId: "seedance-2.0-mini-image-to-video",
      parameters: { duration: 4, quality: "480p", aspectRatio: "9:16", generateAudio: true }, referenceAssetIds: ["UNKNOWN_ASSET"],
    });
    expect(rejectedHistorical.statusCode).toBe(404);
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it("allows a historical asset with a verified original file to receive a non-billable draft quote", async () => {
    const root = await fixture();
    await writeFile(path.join(root, "assets", "sample.png"), Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+nmZsAAAAASUVORK5CYII=", "base64"));
    const registryPath = path.join(root, "assets", "registry.json");
    const sampleBytes = await readFile(path.join(root, "assets", "sample.png"));
    const sourceHash = createHash("sha256").update(sampleBytes).digest("hex");
    const registry = JSON.parse(await readFile(registryPath, "utf8")) as { assets: { asset_id: string; canonical_status: string; source_hash?: Record<string, string> }[] };
    const historical = registry.assets.find(item => item.asset_id === "CHAR_SAMPLE")!;
    historical.canonical_status = "HISTORICAL";
    historical.source_hash = { "assets/sample.png": sourceHash };
    await writeFile(registryPath, JSON.stringify(registry, null, 2));
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(new Response(JSON.stringify({
      meta: { pricing_version: "historical-preflight", fresh_until: new Date(Date.now() + 60_000).toISOString() },
      models: [{ model_id: "seedance-2.0-mini-image-to-video", components: [{ unit: "output_second", rate: { usd: "0.04" }, minimum_charge: { usd: "0.07" }, billing_rule: "per_second" }], parameters: [{ name: "duration", default: 4, minimum: "1", maximum: "15" }] }],
    }), { status: 200, headers: { "content-type": "application/json" } }));
    const instance = api(undefined, fetcher);
    const sessionId = await open(instance, root, "READ_ONLY");
    const response = await request(instance, "POST", `/api/v1/projects/${sessionId}/video-generation/preflight-estimate`, {
      prompt: "Historical reference quote only.", modelId: "seedance-2.0-mini-image-to-video",
      parameters: { duration: 4, quality: "480p", aspectRatio: "9:16", generateAudio: true }, referenceAssetIds: ["CHAR_SAMPLE"],
    });
    expect(response.statusCode).toBe(200);
    expect(data<{ estimate: { estimateId?: string; estimatedCostUsd: number } }>(response).estimate).toMatchObject({ estimatedCostUsd: 0.16 });
    expect(data<{ estimate: { estimateId?: string } }>(response).estimate.estimateId).toBeUndefined();
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(data<unknown[]>(await request(instance, "GET", `/api/v1/projects/${sessionId}/video-generation/shots`)).length).toBe(0);
    expect(data<unknown[]>(await request(instance, "GET", `/api/v1/projects/${sessionId}/video-generation/jobs`)).length).toBe(0);
  });

  it("requires explicit cost confirmation and keeps real generation blocked in READ_ONLY", async () => {
    const root = await fixture();
    const instance = api();
    const sessionId = await open(instance, root, "READ_ONLY");
    const endpoint = `/api/v1/projects/${sessionId}/video-generation/generate`;
    const base = {
      shotId: "00000000-0000-4000-8000-000000000001",
      modelId: "seedance-2.0-mini-image-to-video",
      parameters: { duration: 4, quality: "480p", aspectRatio: "9:16", generateAudio: true },
      referenceAssetIds: ["CHAR_SAMPLE"], estimateId: "a".repeat(64),
    };
    const unconfirmed = await request(instance, "POST", endpoint, { ...base, confirmCost: false });
    expect(unconfirmed.statusCode).toBe(400);
    const confirmedButReadOnly = await request(instance, "POST", endpoint, { ...base, confirmCost: true });
    expect(confirmedButReadOnly.statusCode).toBe(403);
    expect(errorCode(confirmedButReadOnly)).toBe("READ_ONLY");
    expect(data<unknown[]>(await request(instance, "GET", `/api/v1/projects/${sessionId}/video-generation/jobs`)).length).toBe(0);
    expect(data<unknown[]>(await request(instance, "GET", `/api/v1/projects/${sessionId}/video-generation/shots`)).length).toBe(0);
  });

  it("closes a project session without deleting project files", async () => {
    const root = await fixture();
    const instance = api();
    const sessionId = await open(instance, root, "READ_ONLY");
    expect((await request(instance, "DELETE", `/api/v1/projects/${sessionId}`)).statusCode).toBe(200);
    expect(errorCode(await request(instance, "GET", `/api/v1/projects/${sessionId}`))).toBe("SESSION_NOT_FOUND");
    expect(await readFile(path.join(root, "project.sds.json"), "utf8")).toContain('"schema_version"');
  });

  it("reopens a project and retains authoritative production documents", async () => {
    const root = await fixture();
    const instance = api();
    const first = await open(instance, root);
    await request(instance, "POST", `/api/v1/projects/${first}/episodes`, { code: "EP001" });
    await request(instance, "DELETE", `/api/v1/projects/${first}`);
    const second = await open(instance, root);
    expect(data<unknown[]>(await request(instance, "GET", `/api/v1/projects/${second}/episodes`))).toHaveLength(1);
  });

  it("rebuilds the index through the Application use case", async () => {
    const root = await fixture();
    const instance = api();
    const sessionId = await open(instance, root);
    const response = await request(instance, "POST", `/api/v1/projects/${sessionId}/index/rebuild`);
    expect(response.statusCode).toBe(200);
    expect(data<{ rebuild_status: string }>(response).rebuild_status).toBe("SUCCEEDED");
  });

  it("rejects READ_ONLY writes without creating documents or SQLite", async () => {
    const root = await fixture();
    const instance = api();
    const sessionId = await open(instance, root, "READ_ONLY");
    const before = await readFile(path.join(root, "project.sds.json"), "utf8");
    const response = await request(instance, "POST", `/api/v1/projects/${sessionId}/episodes`, { code: "EP001" });
    expect(response.statusCode).toBe(403);
    expect(errorCode(response)).toBe("READ_ONLY");
    expect(await readFile(path.join(root, "project.sds.json"), "utf8")).toBe(before);
    await expect(readFile(path.join(root, ".studio", "studio.db"))).rejects.toThrow();
    await expect(readFile(path.join(root, "episodes", "EP001", "episode.json"))).rejects.toThrow();
    const rebuild = await request(instance, "POST", `/api/v1/projects/${sessionId}/index/rebuild`);
    expect(rebuild.statusCode).toBe(403);
    expect(errorCode(rebuild)).toBe("READ_ONLY");
  });

  it("rejects invalid project roots", async () => {
    const response = await request(api(), "POST", "/api/v1/projects/open", { projectRoot: "relative/path", mode: "READ_ONLY" });
    expect(response.statusCode).toBe(400);
    expect(errorCode(response)).toBe("INVALID_PROJECT_ROOT");
  });

  it("returns a safe error for an unknown session", async () => {
    const response = await request(api(), "GET", "/api/v1/projects/not-a-session");
    expect(response.statusCode).toBe(404);
    expect(errorCode(response)).toBe("SESSION_NOT_FOUND");
  });

  it("rejects malformed DTOs", async () => {
    const root = await fixture();
    const instance = api();
    const sessionId = await open(instance, root);
    const response = await request(instance, "POST", `/api/v1/projects/${sessionId}/episodes`, { code: "bad/path", extra: true });
    expect(response.statusCode).toBe(400);
    expect(errorCode(response)).toBe("INVALID_INPUT");
  });

});

describe("HTTP listener", () => {
  it("does not configure or call a live provider without the temporary opt-in", () => {
    expect(readNarrativeReasoningProvider({ VERTORIA_NARRATIVE_AI_BASE_URL: "https://api.example.test/v1", VERTORIA_NARRATIVE_AI_MODEL: "m", VERTORIA_NARRATIVE_AI_API_KEY: "server-only" })).toBeUndefined();
    expect(readNarrativeReasoningProvider({ VERTORIA_NARRATIVE_AI_PROVIDER: "gemini", VERTORIA_NARRATIVE_AI_MODEL: "gemini-3.8-flash", VERTORIA_NARRATIVE_AI_API_KEY: "server-only" })).toBeUndefined();
  });

  it("selects the native Gemini provider only after the temporary live opt-in", () => {
    const provider = readNarrativeReasoningProvider({ VERTORIA_ALLOW_LIVE_AI_SMOKE: "1", VERTORIA_NARRATIVE_AI_PROVIDER: "gemini", VERTORIA_NARRATIVE_AI_MODEL: "gemini-3.8-flash", VERTORIA_NARRATIVE_AI_API_KEY: "server-only" });
    expect(provider?.providerId).toBe("GEMINI");
    expect(provider?.model).toBe("gemini-3.8-flash");
    expect(() => readNarrativeReasoningProvider({ VERTORIA_ALLOW_LIVE_AI_SMOKE: "1", VERTORIA_NARRATIVE_AI_PROVIDER: "other", VERTORIA_NARRATIVE_AI_MODEL: "m", VERTORIA_NARRATIVE_AI_API_KEY: "server-only" })).toThrow(/must be gemini/);
    expect(() => readNarrativeReasoningProvider({ VERTORIA_ALLOW_LIVE_AI_SMOKE: "1", VERTORIA_NARRATIVE_AI_MODEL: "m", VERTORIA_NARRATIVE_AI_API_KEY: "server-only" })).toThrow(/endpoint/);
  });

  it("uses loopback defaults and rejects a public bind address", () => {
    expect(readServerConfig({})).toEqual({ host: "127.0.0.1", port: 4780 });
    expect(readServerConfig({ VERTORIA_HOST: "127.0.0.2", VERTORIA_PORT: "4790" })).toEqual({ host: "127.0.0.2", port: 4790 });
    expect(() => readServerConfig({ VERTORIA_HOST: "0.0.0.0" })).toThrow(/loopback/);
  });

  it("serves health on a real ephemeral loopback socket without CORS", async () => {
    const instance = api();
    const app = createVertoriaServer({ host: "127.0.0.1", port: 0, api: instance });
    await app.listen();
    try {
      const address = app.server.address();
      if (!address || typeof address === "string") throw new Error("Expected TCP listener");
      expect(address.address).toBe("127.0.0.1");
      const response = await fetch(`http://127.0.0.1:${address.port}/health`);
      expect(response.status).toBe(200);
      expect(response.headers.get("access-control-allow-origin")).toBeNull();
      const health = await response.json() as { data: { app: string; serverVersion: string; buildId: string; startedAt: string; pid: number; port: number } };
      expect(health.data).toMatchObject({ app: "Vertoria", serverVersion: "0.1.0", pid: process.pid, port: address.port });
      expect(health.data.buildId).toMatch(/^[a-f0-9]{12}$/);
      expect(Number.isNaN(Date.parse(health.data.startedAt))).toBe(false);
      const rejectedHealth = await fetch(`http://127.0.0.1:${address.port}/health`, { headers: { origin: "https://attacker.example" } });
      expect(rejectedHealth.status).toBe(403);
      const page = await fetch(`http://127.0.0.1:${address.port}/`);
      expect(page.status).toBe(200);
      const csp = page.headers.get("content-security-policy");
      expect(csp).toContain("img-src 'self' data: blob:");
      expect(csp).toContain("media-src 'self' blob:");
      const protectedResponse = await fetch(`http://127.0.0.1:${address.port}/api/v1/projects/open`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ projectRoot: "relative/path", mode: "READ_ONLY" }),
      });
      expect(protectedResponse.status).toBe(401);
      expect(await protectedResponse.json()).toMatchObject({ error: { code: "INVALID_LOCAL_TOKEN" } });
    } finally {
      await app.close();
    }
  });

  it("serves every hashed JS/CSS asset referenced by the current Vite entry and its dynamic chunks", async () => {
    const viteConfig = await readFile(path.resolve(process.cwd(), "apps/web/vite.config.ts"), "utf8");
    expect(viteConfig).toMatch(/emptyOutDir:\s*false/);
    const instance = api();
    const app = createVertoriaServer({ host: "127.0.0.1", port: 0, api: instance });
    await app.listen();
    try {
      const address = app.server.address();
      if (!address || typeof address === "string") throw new Error("Expected TCP listener");
      const base = `http://127.0.0.1:${address.port}`;
      const page = await fetch(`${base}/`);
      expect(page.status).toBe(200);
      expect(page.headers.get("content-type")).toMatch(/^text\/html\b/);
      expect(page.headers.get("cache-control")).toBe("no-store");
      const html = await page.text();
      const entry = html.match(/<script[^>]+src="(\/assets\/[^\"]+\.js)"/);
      expect(entry?.[1]).toBeTruthy();
      const initialAssets = new Set([
        entry![1],
        ...[...html.matchAll(/<link[^>]+href="(\/assets\/[^\"]+\.(?:js|css))"/g)].map((match) => match[1]),
      ]);
      const pending = [...initialAssets];
      const visited = new Set<string>();

      while (pending.length) {
        const assetPath = pending.shift()!;
        if (visited.has(assetPath)) continue;
        visited.add(assetPath);
        const response = await fetch(`${base}${assetPath}`);
        expect(response.status, assetPath).toBe(200);
        const contentType = response.headers.get("content-type") ?? "";
        expect(contentType, assetPath).toMatch(assetPath.endsWith(".css") ? /^text\/css\b/ : /^(?:text|application)\/javascript\b/);
        const body = await response.text();
        expect(body.length, assetPath).toBeGreaterThan(0);

        if (assetPath.endsWith(".js")) {
          for (const match of body.matchAll(/([\"'`])(\/?assets\/[^\"'`\s]+?\.(?:js|css))\1/g)) {
            const referenced = match[2]!.startsWith("/") ? match[2]! : `/${match[2]}`;
            if (!visited.has(referenced)) pending.push(referenced);
          }
        }
      }

      expect(visited.has(entry![1]!)).toBe(true);
      expect([...visited].some((asset) => asset.endsWith(".css"))).toBe(true);
    } finally {
      await app.close();
    }
  });

  it("fails on an occupied configured port without silently selecting another port", async () => {
    const blocker = createTcpServer();
    await new Promise<void>((resolve) => blocker.listen(0, "127.0.0.1", resolve));
    const address = blocker.address();
    if (!address || typeof address === "string") throw new Error("Expected TCP listener");
    const app = createVertoriaServer({ host: "127.0.0.1", port: address.port, api: api() });
    try {
      await expect(app.listen()).rejects.toMatchObject({ code: "EADDRINUSE" });
      expect(blocker.address()).toMatchObject({ port: address.port });
    } finally {
      await app.close();
      await new Promise<void>((resolve, reject) => blocker.close((error) => error ? reject(error) : resolve()));
    }
  });

  it("returns a structured error for malformed JSON over HTTP", async () => {
    const instance = api();
    const app = createVertoriaServer({ host: "127.0.0.1", port: 0, api: instance });
    await app.listen();
    try {
      const address = app.server.address();
      if (!address || typeof address === "string") throw new Error("Expected TCP listener");
      const response = await fetch(`http://127.0.0.1:${address.port}/api/v1/projects/open`, {
        method: "POST",
        headers: { "content-type": "application/json", "x-vertoria-token": token },
        body: "{invalid",
      });
      expect(response.status).toBe(400);
      expect(await response.json()).toMatchObject({ error: { code: "MALFORMED_BODY" } });
    } finally {
      await app.close();
    }
  });
});



import { afterEach, describe, expect, it } from "vitest";
import { readFile, writeFile } from "node:fs/promises";
import { mkdir } from "node:fs/promises";
import { createHash } from "node:crypto";
import { mkdtemp } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { strToU8, unzipSync, zipSync } from "fflate";
import { VertoriaApplicationApi, type ApiResponse } from "../apps/server/src/application-api.js";
import { makeDocx } from "./document-fixtures.js";
import { makeFixtureCopy, removeFixtureCopy } from "./helpers.js";

const token = "writing-documents-test-token";
const roots: string[] = [];
const apis: VertoriaApplicationApi[] = [];
const bytes = (text: string) => new Uint8Array(makeDocx([text]));
const clientId = "writing-test-client-0001";
const leaseCache = new WeakMap<VertoriaApplicationApi, Map<string, string>>();
const modeBySession = new WeakMap<VertoriaApplicationApi, Map<string, string>>();
const rawRequest = (api: VertoriaApplicationApi, method: string, url: string, body?: unknown, headers: Record<string, string> = {}) => api.handle({ method, url, headers: { host: "localhost", "x-vertoria-token": token, ...headers }, ...(body === undefined ? {} : { body }) });
const request = async (api: VertoriaApplicationApi, method: string, url: string, body?: unknown, headers: Record<string, string> = {}) => {
  const opened = url.match(/^\/api\/v1\/projects\/([^/]+)\/writing\/documents\/([^/?]+)(?:\/versions\/[^/]+\/restore)?$/);
  const mutatingDocument = opened && (method === "PUT" || method === "PATCH" || url.includes("/restore"));
  const mode = modeBySession.get(api)?.get(opened?.[1] ?? "");
  if (mutatingDocument && mode === "READ_WRITE" && !headers["x-writing-lease"]) {
    const key = `${opened![1]}:${opened![2]}`; let leases = leaseCache.get(api); if (!leases) { leases = new Map(); leaseCache.set(api, leases); }
    let lease = leases.get(key);
    if (!lease) {
      const acquired = await rawRequest(api, "POST", `/api/v1/projects/${opened![1]}/writing/documents/${opened![2]}/lease`, { clientId });
      if (acquired.statusCode === 201) { lease = (acquired.body as { data: { leaseToken: string } }).data.leaseToken; leases.set(key, lease); }
    }
    if (lease) headers = { ...headers, "x-writing-client": clientId, "x-writing-lease": lease };
  }
  const response = await rawRequest(api, method, url, body, headers);
  if (method === "POST" && url === "/api/v1/projects/open" && response.statusCode === 201) {
    const data = (response.body as { data: { session_id: string; access_mode: string } }).data; let modes = modeBySession.get(api); if (!modes) { modes = new Map(); modeBySession.set(api, modes); } modes.set(data.session_id, data.access_mode);
  }
  return response;
};
const data = <T,>(response: ApiResponse) => (response.body as { data: T }).data;
const code = (response: ApiResponse) => (response.body as { error: { code: string } }).error.code;

async function setup(mode: "READ_ONLY" | "READ_WRITE" = "READ_WRITE") {
  const root = await makeFixtureCopy(); roots.push(root);
  const temp = await mkdtemp(path.join(os.tmpdir(), "vertoria-writing-api-")); roots.push(temp);
  const api = new VertoriaApplicationApi({ token, recentProjectsStore: { record: async () => undefined, list: async () => [], remove: async () => false, last: async () => null } }); apis.push(api);
  const opened = await request(api, "POST", "/api/v1/projects/open", { projectRoot: root, mode });
  const sessionId = data<{ session_id: string }>(opened).session_id;
  return { root, api, base: `/api/v1/projects/${sessionId}/writing/documents` };
}

afterEach(async () => { await Promise.all(apis.splice(0).map((api) => api.close())); await Promise.all(roots.splice(0).map(removeFixtureCopy)); });

describe("Writing documents persistence API", () => {
  it("requires a strong If-Match for every existing-document replacement", async () => {
    const { api, base } = await setup();
    const created = data<{ id: string; etag: string }>(await request(api, "POST", base, bytes("PRECONDITION BASE")));
    expect((await request(api, "PUT", `${base}/${created.id}`, bytes("MISSING ETAG"))).statusCode).toBe(428);
    expect((await request(api, "PUT", `${base}/${created.id}`, bytes("WILDCARD"), { "if-match": "*" })).statusCode).toBe(400);
    const current = await request(api, "GET", `${base}/${created.id}`);
    expect(current.etag).toBe(created.etag);
  });

  it("transfers exclusive ownership with a one-use scoped ticket and fences the former editor", async () => {
    const { root, api, base } = await setup();
    const created = data<{ id: string; etag: string }>(await request(api, "POST", base, bytes("HANDOFF BASE")));
    const sourceSession = base.split("/")[4]!;
    const targetOpened = data<{ session_id: string }>(await request(api, "POST", "/api/v1/projects/open", { projectRoot: root, mode: "READ_WRITE" }));
    const targetSession = targetOpened.session_id;
    const leaseUrl = `${base}/${created.id}/lease`;
    const sourceLease = data<{ leaseToken: string; fencingToken: number }>(await request(api, "POST", leaseUrl, { clientId }));
    expect((await request(api, "POST", `${base}/${created.id}/lease`, { clientId: "writing-test-client-0002" })).statusCode).toBe(423);
    const recipientClientId = "writing-target-client-0002";
    const ticket = data<{ ticket: string }>(await request(api, "POST", `${base}/${created.id}/handoff`, { expectedEtag: created.etag, recipientClientId, flushConfirmed: true }, { "x-writing-client": clientId, "x-writing-lease": sourceLease.leaseToken }));
    const targetBase = `/api/v1/projects/${targetSession}/writing/documents`;
    const targetLease = data<{ leaseToken: string; fencingToken: number }>(await request(api, "POST", `/api/v1/projects/${targetSession}/writing/handoff/consume`, { ticket: ticket.ticket, recipientClientId, documentId: created.id }));
    expect(targetLease.fencingToken).toBeGreaterThan(sourceLease.fencingToken);
    const formerWrite = await request(api, "PUT", `${base}/${created.id}`, bytes("OLD OWNER"), { "if-match": `"${created.etag}"`, "x-writing-client": clientId, "x-writing-lease": sourceLease.leaseToken });
    expect(formerWrite.statusCode).toBe(423);
    const current = await request(api, "GET", `${targetBase}/${created.id}`);
    const accepted = await request(api, "PUT", `${targetBase}/${created.id}`, bytes("NEW OWNER"), { "if-match": `"${current.etag}"`, "x-writing-client": recipientClientId, "x-writing-lease": targetLease.leaseToken });
    expect(accepted.statusCode).toBe(200);
    const reused = await request(api, "POST", `/api/v1/projects/${targetSession}/writing/handoff/consume`, { ticket: ticket.ticket, recipientClientId, documentId: created.id });
    expect(reused.statusCode).toBe(410);
    expect(sourceSession).not.toBe(targetSession);
  });

  it("keeps UUID identity across edits and rename, restores bytes, and preserves the current version after a stale-save failure", async () => {
    const { api, base } = await setup();
    const first = data<{ id: string; etag: string; name: string }>(await request(api, "POST", base, bytes("DOC-A ORIGINAL")));
    const second = data<{ id: string }>(await request(api, "POST", base, bytes("DOC-B ORIGINAL")));
    expect(first.id).toMatch(/^[0-9a-f-]{36}$/i);
    expect(second.id).not.toBe(first.id);

    const saved = data<{ etag: string }>(await request(api, "PUT", `${base}/${first.id}`, bytes("DOC-A MARKER"), { "if-match": `"${first.etag}"` }));
    const stale = await request(api, "PUT", `${base}/${first.id}`, bytes("STALE OVERWRITE"), { "if-match": `"${first.etag}"` });
    expect(stale.statusCode).toBe(409);
    const restored = await request(api, "GET", `${base}/${first.id}`);
    expect(restored.statusCode).toBe(200);
    expect(Buffer.compare(Buffer.from(restored.bytes!), Buffer.from(bytes("DOC-A MARKER")))).toBe(0);
    expect(restored.etag).toBe(saved.etag);

    const renamed = data<{ id: string; name: string }>(await request(api, "PATCH", `${base}/${first.id}`, { name: "DOC-A-renombrado.docx" }, { "if-match": `"${saved.etag}"` }));
    expect(renamed.id).toBe(first.id);
    expect(renamed.name).toBe("DOC-A-renombrado.docx");
    const listing = data<{ id: string }[]>(await request(api, "GET", base));
    expect(listing).toHaveLength(2);
    expect(listing.map((document) => document.id)).toContain(second.id);
  });

  it("enforces READ_ONLY, UUID/path validation, DOCX signature and non-destructive delete behavior", async () => {
    const { api, base } = await setup("READ_ONLY");
    expect((await request(api, "POST", base, bytes("DOCX"))).statusCode).toBe(403);
    expect((await request(api, "POST", `${base}/00000000-0000-4000-8000-000000000000/lease`, { clientId })).statusCode).toBe(403);
    expect(code(await request(api, "POST", base, new Uint8Array([1, 2, 3, 4])))).toBe("READ_ONLY");
    expect((await request(api, "GET", `${base}/../../outside`)).statusCode).toBe(404);
    expect((await request(api, "DELETE", `${base}/00000000-0000-4000-8000-000000000000`)).statusCode).toBe(409);
  });

  it("persists, previews and restores revisions without deleting prior versions", async () => {
    const { api, base } = await setup();
    const v1Bytes = bytes("QA_HISTORIAL_R4 V1");
    const v2Bytes = bytes("QA_HISTORIAL_R4 V2");
    const v3Bytes = bytes("QA_HISTORIAL_R4 V3");
    const created = data<{ id: string; etag: string }>(await request(api, "POST", base, v1Bytes));
    const v2 = data<{ etag: string }>(await request(api, "PUT", `${base}/${created.id}`, v2Bytes, { "if-match": `"${created.etag}"` }));
    const v3 = data<{ etag: string }>(await request(api, "PUT", `${base}/${created.id}`, v3Bytes, { "if-match": `"${v2.etag}"` }));

    const listed = data<{ currentRevision: number; versions: { revision: number; etag: string }[] }>(await request(api, "GET", `${base}/${created.id}/versions`));
    expect(listed.currentRevision).toBe(3);
    expect(listed.versions.map((item) => item.revision)).toEqual([3, 2, 1]);
    expect(new Set(listed.versions.map((item) => item.etag)).size).toBe(3);
    const preview = await request(api, "GET", `${base}/${created.id}/versions/1`);
    expect(preview.statusCode).toBe(200);
    expect(Buffer.compare(Buffer.from(preview.bytes!), Buffer.from(v1Bytes))).toBe(0);
    const currentBeforeRestore = await request(api, "GET", `${base}/${created.id}`);
    expect(currentBeforeRestore.etag).toBe(v3.etag);

    const restored = data<{ etag: string }>(await request(api, "POST", `${base}/${created.id}/versions/1/restore`, undefined, { "if-match": `"${v3.etag}"` }));
    expect(restored.etag).toBe(created.etag);
    const restoredBytes = await request(api, "GET", `${base}/${created.id}`);
    expect(Buffer.compare(Buffer.from(restoredBytes.bytes!), Buffer.from(v1Bytes))).toBe(0);
    const afterRestore = data<{ currentRevision: number; versions: { revision: number; etag: string; reason: string; restoredFromRevision?: number }[] }>(await request(api, "GET", `${base}/${created.id}/versions`));
    expect(afterRestore.currentRevision).toBe(4);
    expect(afterRestore.versions.map((item) => item.revision)).toEqual([4, 3, 2, 1]);
    expect(afterRestore.versions[0]).toMatchObject({ reason: "RESTORE", restoredFromRevision: 1, etag: created.etag });
    expect(afterRestore.versions.find((item) => item.revision === 3)?.etag).toBe(v3.etag);
  });

  it("rejects stale, cross-document, missing and corrupted versions and blocks restore in READ_ONLY", async () => {
    const { root, api, base } = await setup();
    const original = bytes("DOC-A V1");
    const created = data<{ id: string; etag: string }>(await request(api, "POST", base, original));
    const other = data<{ id: string }>(await request(api, "POST", base, bytes("DOC-B V1")));
    expect((await request(api, "GET", `${base}/${other.id}/versions/2`)).statusCode).toBe(404);
    expect((await request(api, "GET", `${base}/${created.id}/versions/0`)).statusCode).toBe(400);
    expect((await request(api, "POST", `${base}/${created.id}/versions/1/restore`, undefined, { "if-match": `"${"0".repeat(64)}"` })).statusCode).toBe(409);

    const readOnly = data<{ session_id: string }>(await request(api, "POST", "/api/v1/projects/open", { projectRoot: root, mode: "READ_ONLY" }));
    const readOnlyBase = `/api/v1/projects/${readOnly.session_id}/writing/documents`;
    expect((await request(api, "GET", `${readOnlyBase}/${created.id}/versions`)).statusCode).toBe(200);
    expect((await request(api, "POST", `${readOnlyBase}/${created.id}/versions/1/restore`, undefined, { "if-match": `"${created.etag}"` })).statusCode).toBe(403);

    const contentPath = path.join(root, ".studio", "writing", "documents", created.id, `${created.etag}.docx`);
    const corrupted = Buffer.from(await readFile(contentPath));
    corrupted[corrupted.length - 1] = (corrupted.at(-1) ?? 0) ^ 0xff;
    await writeFile(contentPath, corrupted);
    expect(code(await request(api, "GET", `${base}/${created.id}/versions`))).toBe("DOCUMENT_REVISION_INTEGRITY_ERROR");
  });

  it("serializes concurrent writes against the same ETag and avoids duplicate no-op revisions", async () => {
    const { api, base } = await setup();
    const created = data<{ id: string; etag: string }>(await request(api, "POST", base, bytes("BASE")));
    const preacquired = data<{ leaseToken: string }>(await request(api, "POST", `${base}/${created.id}/lease`, { clientId }));
    const sessionId = base.split("/")[4]!; let leases = leaseCache.get(api); if (!leases) { leases = new Map(); leaseCache.set(api, leases); } leases.set(`${sessionId}:${created.id}`, preacquired.leaseToken);
    const candidates = [bytes("FIRST"), bytes("SECOND")];
    const outcomes = await Promise.all(candidates.map((candidate) => request(api, "PUT", `${base}/${created.id}`, candidate, { "if-match": `"${created.etag}"` })));
    expect(outcomes.filter((item) => item.statusCode === 200)).toHaveLength(1);
    expect(outcomes.filter((item) => item.statusCode === 409)).toHaveLength(1);
    const current = await request(api, "GET", `${base}/${created.id}`);
    const winningBytes = candidates[outcomes.findIndex((item) => item.statusCode === 200)]!;
    await request(api, "PUT", `${base}/${created.id}`, winningBytes, { "if-match": `"${current.etag}"` });
    const history = data<{ versions: unknown[] }>(await request(api, "GET", `${base}/${created.id}/versions`));
    expect(history.versions).toHaveLength(2);
  });

  it("does not create a revision when Casual Docs only refreshes the DOCX modified timestamp", async () => {
    const { api, base } = await setup();
    const packageWithTimestamp = (modified: string) => {
      const entries = unzipSync(bytes("UNCHANGED SEMANTIC CONTENT"));
      entries["docProps/core.xml"] = strToU8(`<?xml version="1.0"?><cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dcterms="http://purl.org/dc/terms/"><dcterms:modified>${modified}</dcterms:modified></cp:coreProperties>`);
      return zipSync(entries);
    };
    const firstBytes = packageWithTimestamp("2026-10-20T17:00:00.000Z");
    const nextBytes = packageWithTimestamp("2026-10-20T17:00:03.000Z");
    const created = data<{ id: string; etag: string }>(await request(api, "POST", base, firstBytes));
    const saved = data<{ etag: string }>(await request(api, "PUT", `${base}/${created.id}`, nextBytes, { "if-match": `"${created.etag}"` }));
    expect(saved.etag).toBe(created.etag);
    const history = data<{ currentRevision: number; versions: unknown[] }>(await request(api, "GET", `${base}/${created.id}/versions`));
    expect(history.currentRevision).toBe(1);
    expect(history.versions).toHaveLength(1);
  });

  it("links only the known current revision for a legacy manifest and never adopts orphan hash files", async () => {
    const { root, api, base } = await setup();
    const id = "4f274e1a-b337-4a7f-9897-c6e745d1ca50";
    const legacyBytes = bytes("LEGACY CURRENT");
    const orphanBytes = bytes("UNATTRIBUTED ORPHAN");
    const etag = createHash("sha256").update(legacyBytes).digest("hex");
    const orphanEtag = createHash("sha256").update(orphanBytes).digest("hex");
    const documentDir = path.join(root, ".studio", "writing", "documents", id);
    await mkdir(documentDir, { recursive: true });
    await writeFile(path.join(documentDir, `${etag}.docx`), legacyBytes);
    await writeFile(path.join(documentDir, `${orphanEtag}.docx`), orphanBytes);
    await writeFile(path.join(documentDir, "document.json"), JSON.stringify({ schemaVersion: 1, id, name: "legacy.docx", size: legacyBytes.byteLength, modifiedAt: Date.parse("2026-10-20T10:00:00.000Z"), etag, createdAt: "2026-10-20T09:00:00.000Z" }));
    const versionsUrl = `${base}/${id}/versions`;
    const first = data<{ currentEtag: string; versions: { revision: number; revisionId: string; etag: string }[] }>(await request(api, "GET", versionsUrl));
    const second = data<{ versions: { revisionId: string; etag: string }[] }>(await request(api, "GET", versionsUrl));
    expect(first.currentEtag).toBe(etag);
    expect(first.versions).toHaveLength(1);
    expect(first.versions[0]).toMatchObject({ revision: 1, etag });
    expect(second.versions[0]?.revisionId).toBe(first.versions[0]?.revisionId);
    expect(first.versions.some((version) => version.etag === orphanEtag)).toBe(false);

    const saved = data<{ etag: string }>(await request(api, "PUT", `${base}/${id}`, bytes("LEGACY SAVED"), { "if-match": `"${etag}"` }));
    const afterSave = data<{ currentRevision: number; versions: { revision: number; etag: string }[] }>(await request(api, "GET", versionsUrl));
    expect(afterSave.currentRevision).toBe(2);
    expect(afterSave.versions.map((version) => version.etag)).toContain(etag);
    expect(afterSave.versions.map((version) => version.etag)).toContain(saved.etag);
    expect(afterSave.versions.map((version) => version.etag)).not.toContain(orphanEtag);
  });
});

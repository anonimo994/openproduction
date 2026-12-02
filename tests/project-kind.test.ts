import { access, mkdir, mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { detectProjectKind } from "../packages/core/src/infrastructure/project-kind.js";
import { openLocalProject } from "../packages/core/src/infrastructure/open-local-project.js";
import { makeFixtureCopy, makeLegacyFixtureCopy, removeFixtureCopy } from "./helpers.js";

const roots: string[] = [];
afterEach(async () => Promise.all(roots.splice(0).map(removeFixtureCopy)));

describe("project kind detection and opening", () => {
  it("reopens an M2A native project READ_WRITE using its native adapter", async () => {
    const root = await makeFixtureCopy();
    roots.push(root);
    expect(await detectProjectKind(root)).toBe("NATIVE_VERTORIA");
    const session = await openLocalProject(root, { mode: "READ_WRITE" });
    expect(session.snapshot.metadata.projectKind).toBe("NATIVE_VERTORIA");
    expect(session.mode).toBe("READ_WRITE");
    await session.close();

    const reopened = await openLocalProject(root, { mode: "READ_WRITE" });
    try {
      expect(reopened.snapshot.metadata.projectKind).toBe("NATIVE_VERTORIA");
      expect(reopened.mode).toBe("READ_WRITE");
      expect(await reopened.production.listEpisodes()).toEqual([]);
      expect(JSON.stringify(reopened.snapshot)).not.toContain(root);
    } finally { await reopened.close(); }
  });

  it("keeps READ_ONLY explicit for a diagnostic open while native normal opens remain writable", async () => {
    const root = await makeFixtureCopy();
    roots.push(root);
    const normal = await openLocalProject(root, { mode: "READ_WRITE" });
    expect(normal.snapshot.metadata.projectKind).toBe("NATIVE_VERTORIA");
    expect(normal.mode).toBe("READ_WRITE");
    await normal.close();
    const diagnostic = await openLocalProject(root, { mode: "READ_ONLY" });
    try {
      expect(diagnostic.snapshot.metadata.projectKind).toBe("NATIVE_VERTORIA");
      expect(diagnostic.mode).toBe("READ_ONLY");
    } finally { await diagnostic.close(); }
  });

  it("forces legacy SDS projects to READ_ONLY even when READ_WRITE was requested", async () => {
    const root = await makeLegacyFixtureCopy();
    roots.push(root);
    expect(await detectProjectKind(root)).toBe("LEGACY_SDS");
    const session = await openLocalProject(root, { mode: "READ_WRITE" });
    try {
      expect(session.snapshot.metadata.projectKind).toBe("LEGACY_SDS");
      expect(session.mode).toBe("READ_ONLY");
      await expect(access(path.join(root, ".studio", "studio.db"))).rejects.toMatchObject({ code: "ENOENT" });
      await expect(session.production.createEpisode({ code: "EP01", title: "No write" })).rejects.toMatchObject({ code: "PROJECT_NOT_WRITABLE" });
    } finally { await session.close(); }
  });

  it("rejects unsupported folders without creating project state", async () => {
    const parent = await mkdtemp(path.join(os.tmpdir(), "vertoria-unsupported-"));
    roots.push(parent);
    const root = path.join(parent, "Carpeta vacia");
    await mkdir(root);
    expect(await detectProjectKind(root)).toBe("UNSUPPORTED");
    await expect(openLocalProject(root, { mode: "READ_WRITE" })).rejects.toMatchObject({ code: "UNSUPPORTED_PROJECT" });
    await expect(access(path.join(root, ".studio"))).rejects.toMatchObject({ code: "ENOENT" });
    await expect(access(path.join(root, ".studio", "studio.db"))).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("opens native projects under Unicode paths without persisting the absolute root", async () => {
    const parent = path.join(os.tmpdir(), `Vertoría Niños ${Date.now()}`);
    await mkdir(parent, { recursive: true });
    const root = await makeFixtureCopy(parent);
    roots.push(parent);
    const session = await openLocalProject(root, { mode: "READ_WRITE" });
    try {
      expect(session.snapshot.metadata.projectKind).toBe("NATIVE_VERTORIA");
      expect(session.mode).toBe("READ_WRITE");
      expect(JSON.stringify(session.snapshot)).not.toContain(root);
    } finally { await session.close(); }
  });
});

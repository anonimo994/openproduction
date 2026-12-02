import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { FileRecentProjectsStore } from "../apps/server/src/recent-projects-store.js";

const roots: string[] = [];
async function temp(): Promise<string> {
  const root = path.join(process.cwd(), `.vertoria-recents-test-${randomUUID()}`); await mkdir(root); roots.push(root); return root;
}
afterEach(async () => { await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true }))); });

describe("local Recent Projects store", () => {
  it("keeps minimal app-local metadata, orders newest first, caps at ten, and marks missing roots", async () => {
    const root = await temp(); const appData = path.join(root, "appdata"); const store = new FileRecentProjectsStore(appData);
    const projects = await Promise.all(Array.from({ length: 12 }, async (_, index) => {
      const projectRoot = path.join(root, `project-${index}`); await mkdir(projectRoot); await writeFile(path.join(projectRoot, "project.sds.json"), "{}", "utf8");
      await store.record({ projectId: `project-${index}`, displayName: `Project ${index}`, projectRoot, lastOpenedAt: new Date(Date.UTC(2026, 9, index + 1, 12)).toISOString() });
      return projectRoot;
    }));
    const listed = await store.list();
    expect(listed).toHaveLength(10);
    expect(listed[0]?.projectId).toBe("project-11");
    expect(listed[0]?.availability).toBe("AVAILABLE");
    await rm(projects[11]!, { recursive: true, force: true });
    expect((await store.last())?.availability).toBe("MISSING");
    const saved = await readFile(path.join(appData, "recent-projects.json"), "utf8");
    expect(saved).not.toMatch(/canon|secret|manifest/i);
    expect(saved).not.toContain("lastAccessMode");
    expect(JSON.parse(saved).projects).toHaveLength(10);
  });

  it("removes only the local recent entry", async () => {
    const root = await temp(); const projectRoot = path.join(root, "project"); await mkdir(projectRoot); await writeFile(path.join(projectRoot, "project.sds.json"), "authoritative project data", "utf8");
    const store = new FileRecentProjectsStore(path.join(root, "appdata"));
    await store.record({ projectId: "p0", displayName: "Project 0", projectRoot: path.join(root, "other-0"), lastOpenedAt: "2026-10-08T10:00:00.000Z" });
    await store.record({ projectId: "p1", displayName: "Project 1", projectRoot, lastOpenedAt: "2026-10-08T11:00:00.000Z" });
    await store.record({ projectId: "p2", displayName: "Project 2", projectRoot: path.join(root, "other-2"), lastOpenedAt: "2026-10-08T12:00:00.000Z" });
    await expect(store.remove("p1")).resolves.toBe(true);
    await expect(store.list()).resolves.toMatchObject([{ projectId: "p2" }, { projectId: "p0" }]);
    await expect(readFile(path.join(projectRoot, "project.sds.json"), "utf8")).resolves.toBe("authoritative project data");
    await store.record({ projectId: "p1", displayName: "Project 1", projectRoot, lastOpenedAt: "2026-10-09T12:00:00.000Z" });
    await expect(store.list()).resolves.toMatchObject([{ projectId: "p1" }, { projectId: "p2" }, { projectId: "p0" }]);
  });

  it("removes a recent even when its project path is missing", async () => {
    const root = await temp(); const missingRoot = path.join(root, "missing-project");
    const store = new FileRecentProjectsStore(path.join(root, "appdata"));
    await store.record({ projectId: "missing", displayName: "Missing", projectRoot: missingRoot, lastOpenedAt: "2026-10-08T12:00:00.000Z" });
    await expect(store.list()).resolves.toMatchObject([{ projectId: "missing", availability: "MISSING" }]);
    await expect(store.remove("missing")).resolves.toBe(true);
    await expect(store.list()).resolves.toEqual([]);
  });

  it("drops the legacy saved access mode when reading old recents", async () => {
    const root = await temp(); const projectRoot = path.join(root, "project"); await mkdir(projectRoot); await writeFile(path.join(projectRoot, "project.sds.json"), "{}", "utf8");
    const appData = path.join(root, "appdata"); await mkdir(appData);
    await writeFile(path.join(appData, "recent-projects.json"), JSON.stringify({ version: 1, projects: [{ projectId: "old", displayName: "Old", projectRoot, lastOpenedAt: "2026-10-08T12:00:00.000Z", lastAccessMode: "READ_WRITE" }] }));
    const store = new FileRecentProjectsStore(appData);
    expect(await store.list()).toMatchObject([{ projectId: "old", availability: "AVAILABLE" }]);
    expect((await store.list())[0]).not.toHaveProperty("lastAccessMode");
    await store.record({ projectId: "new", displayName: "New", projectRoot: path.join(root, "new-project"), lastOpenedAt: "2026-10-09T12:00:00.000Z" });
    expect(await readFile(path.join(appData, "recent-projects.json"), "utf8")).not.toContain("lastAccessMode");
  });
});

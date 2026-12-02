import { readdir, readFile, rm, writeFile, mkdir, access } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { CreateProject } from "../packages/core/src/application/create-project.js";
import { ProjectCreationError } from "../packages/core/src/application/errors.js";
import { LocalProjectCreator } from "../packages/core/src/infrastructure/create-local-project.js";
import { openLocalProject } from "../packages/core/src/infrastructure/open-local-project.js";

const roots: string[] = [];
const id = "11111111-2222-4333-8444-555555555555";
const createdAt = "2026-10-08T12:00:00.000Z";

async function parentDirectory(): Promise<string> {
  const parent = path.join(process.cwd(), `.vertoria-test-m2a-${randomUUID()}`);
  await mkdir(parent);
  roots.push(parent);
  return parent;
}

function useCase(projectId = id): CreateProject {
  return new CreateProject(new LocalProjectCreator(), { idGenerator: () => projectId, clock: () => createdAt });
}

afterEach(async () => { await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true }))); });

describe("M2A project creation", () => {
  it("creates a portable SDS 1.0 project with empty registries and a stable ID", async () => {
    const parent = await parentDirectory();
    const created = await useCase().execute({ displayName: "Niños del Sol", parentDirectory: parent, folderName: "Niños del Sol" });
    expect(created).toMatchObject({ projectRoot: path.join(parent, "Niños del Sol"), projectId: id, displayName: "Niños del Sol", createdAt });

    const manifest = JSON.parse(await readFile(path.join(created.projectRoot, "project.sds.json"), "utf8")) as Record<string, unknown>;
    expect(manifest).toMatchObject({ project_name: "Niños del Sol", project_id: id, schema_version: "1.0", project_root_strategy: "RELATIVE", created_at: createdAt });
    expect(manifest).not.toHaveProperty("project_root");
    expect(JSON.parse(await readFile(path.join(created.projectRoot, "canon", "manifest.json"), "utf8"))).toMatchObject({ chapters: [], publication_copies: [] });
    expect(JSON.parse(await readFile(path.join(created.projectRoot, "assets", "registry.json"), "utf8"))).toMatchObject({ assets: [] });
    expect(JSON.parse(await readFile(path.join(created.projectRoot, ".studio", "aliases.json"), "utf8"))).toMatchObject({ asset_aliases: {}, voice_assets: {} });
    expect(JSON.parse(await readFile(path.join(created.projectRoot, "05_AUDIO", "VOICES", "voice-registry.json"), "utf8"))).toMatchObject({ voices: [] });

    const readOnly = await openLocalProject(created.projectRoot, { mode: "READ_ONLY" });
    expect(readOnly.snapshot.metadata.projectKind).toBe("NATIVE_VERTORIA");
    expect(readOnly.snapshot.metadata).toMatchObject({ name: "Niños del Sol", projectId: id, schemaVersion: "1.0" });
    expect(readOnly.snapshot).toMatchObject({ canonChapters: [], assets: [], aliases: [], voices: [] });
    await readOnly.close();
    const writable = await openLocalProject(created.projectRoot, { mode: "READ_WRITE" });
    expect(writable.mode).toBe("READ_WRITE");
    expect(await writable.production.listEpisodes()).toEqual([]);
    await writable.close();
    const reopened = await openLocalProject(created.projectRoot, { mode: "READ_WRITE" });
    expect(reopened.snapshot.metadata.projectKind).toBe("NATIVE_VERTORIA");
    expect(reopened.mode).toBe("READ_WRITE");
    await reopened.close();
    await expect(access(path.join(created.projectRoot, ".studio", "studio.db"))).resolves.toBeUndefined();
    expect(await readdir(parent)).toEqual(["Niños del Sol"]);
  });

  it("rejects existing non-empty and empty targets without changing their contents", async () => {
    const parent = await parentDirectory();
    const nonEmpty = path.join(parent, "existing");
    await mkdir(nonEmpty);
    await writeFile(path.join(nonEmpty, "keep.txt"), "preserve", "utf8");
    const empty = path.join(parent, "empty");
    await mkdir(empty);

    await expect(useCase().execute({ displayName: "Existing", parentDirectory: parent, folderName: "existing" }))
      .rejects.toMatchObject({ code: "PROJECT_ALREADY_EXISTS" });
    await expect(useCase().execute({ displayName: "Empty", parentDirectory: parent, folderName: "empty" }))
      .rejects.toMatchObject({ code: "PROJECT_ALREADY_EXISTS" });
    expect(await readFile(path.join(nonEmpty, "keep.txt"), "utf8")).toBe("preserve");
    expect(await readdir(empty)).toEqual([]);
  });

  it.each(["..", "..\\child", "C:\\child", "CON", "NUL", "folder.", "folder ", "bad/name"]) (
    "rejects unsafe or non-portable folder name %s before creating anything",
    async (folderName) => {
      const parent = await parentDirectory();
      await expect(useCase().execute({ displayName: "Unsafe", parentDirectory: parent, folderName }))
        .rejects.toBeInstanceOf(ProjectCreationError);
      expect(await readdir(parent)).toEqual([]);
    },
  );

  it("cleans only its staging directory when scaffold validation fails", async () => {
    const parent = await parentDirectory();
    await expect(useCase("not-a-uuid").execute({ displayName: "Failure", parentDirectory: parent, folderName: "failure" }))
      .rejects.toMatchObject({ code: "PROJECT_CREATION_FAILED" });
    expect(await readdir(parent)).toEqual([]);
  });
});

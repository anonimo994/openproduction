import { readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { ProjectOpenError } from "../packages/core/src/application/errors.js";
import { openProject } from "../packages/core/src/application/open-project.js";
import { resolveAssetId, toRelativeProjectPath } from "../packages/core/src/domain/model.js";
import { LocalProjectStorage } from "../packages/core/src/infrastructure/storage/local-project-storage.js";
import { LegacySdsProjectAdapter } from "../packages/core/src/infrastructure/sds/legacy-sds-project-adapter.js";
import { makeLegacyFixtureCopy, removeFixtureCopy } from "./helpers.js";

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map(removeFixtureCopy));
});

async function openFixture(): Promise<{
  root: string;
  adapter: LegacySdsProjectAdapter;
  storage: LocalProjectStorage;
}> {
  const root = await makeLegacyFixtureCopy();
  roots.push(root);
  const storage = new LocalProjectStorage(root);
  return { root, storage, adapter: new LegacySdsProjectAdapter(storage) };
}

describe("LegacySdsProjectAdapter", () => {
  it("opens the minimal SDS fixture and builds a portable snapshot", async () => {
    const { adapter } = await openFixture();
    const snapshot = await adapter.open();

    expect(snapshot.metadata).toMatchObject({ name: "Fixture Narrative", format: "SDS", schemaVersion: "1.0" });
    expect(snapshot.canonChapters).toHaveLength(2);
    expect(snapshot.assets).toHaveLength(2);
    expect(snapshot.aliases).toHaveLength(1);
    expect(snapshot.voices).toHaveLength(1);
    expect(JSON.stringify(snapshot)).not.toContain(path.resolve("."));
    expect(snapshot.metadata.canonManifestPath).toBe("canon/manifest.json");
  });

  it("exposes the adapter through the application boundary", async () => {
    const { adapter } = await openFixture();
    expect((await openProject(adapter)).metadata.format).toBe("SDS");
  });

  it("rejects an invalid project manifest", async () => {
    const { root, adapter } = await openFixture();
    await writeFile(path.join(root, "project.sds.json"), "{invalid", "utf8");
    await expect(adapter.open()).rejects.toMatchObject({ code: "INVALID_PROJECT_MANIFEST" });
  });

  it("rejects an unsupported SDS schema version", async () => {
    const { root, adapter } = await openFixture();
    const manifest = JSON.parse(await readFile(path.join(root, "project.sds.json"), "utf8")) as Record<string, unknown>;
    manifest.schema_version = "2.0";
    await writeFile(path.join(root, "project.sds.json"), JSON.stringify(manifest), "utf8");
    await expect(adapter.open()).rejects.toMatchObject({ code: "UNSUPPORTED_SCHEMA_VERSION" });
  });

  it("rejects manifest path traversal before reading outside the root", async () => {
    const { root, adapter } = await openFixture();
    const manifest = JSON.parse(await readFile(path.join(root, "project.sds.json"), "utf8")) as Record<string, unknown>;
    manifest.canon_manifest = "../outside.json";
    await writeFile(path.join(root, "project.sds.json"), JSON.stringify(manifest), "utf8");
    await expect(adapter.open()).rejects.toMatchObject({ code: "PATH_ESCAPE" });
  });

  it("rejects a missing required project manifest", async () => {
    const { root, adapter } = await openFixture();
    await rm(path.join(root, "project.sds.json"));
    await expect(adapter.open()).rejects.toMatchObject({ code: "MISSING_REQUIRED_MANIFEST" });
  });

  it("rejects a missing required canon manifest", async () => {
    const { root, adapter } = await openFixture();
    await rm(path.join(root, "canon", "manifest.json"));
    await expect(adapter.open()).rejects.toMatchObject({ code: "MISSING_REQUIRED_MANIFEST" });
  });

  it("rejects unsupported required document schema versions", async () => {
    const { root, adapter } = await openFixture();
    const canonPath = path.join(root, "canon", "manifest.json");
    const manifest = JSON.parse(await readFile(canonPath, "utf8")) as Record<string, unknown>;
    manifest.schema_version = "2.0";
    await writeFile(canonPath, JSON.stringify(manifest), "utf8");
    await expect(adapter.open()).rejects.toMatchObject({ code: "UNSUPPORTED_SCHEMA_VERSION" });
  });

  it("preserves canon statuses and distinguishes chapter records from publication copies", async () => {
    const { adapter } = await openFixture();
    const snapshot = await adapter.open();
    expect(snapshot.canonChapters.find((chapter) => chapter.chapterId === "CH001")).toMatchObject({
      status: "ACTIVE_CANON", activeCanon: true, recordKind: "chapter",
    });
    expect(snapshot.canonChapters.find((chapter) => chapter.chapterId === "CH002")).toMatchObject({
      status: "WORKING_DRAFT", activeCanon: false, recordKind: "publication_copy",
    });
  });

  it("resolves canonical IDs and exact aliases without fuzzy matching", async () => {
    const { adapter } = await openFixture();
    const snapshot = await adapter.open();
    expect(resolveAssetId("CHAR_SAMPLE", snapshot)).toBe("CHAR_SAMPLE");
    expect(resolveAssetId("SAMPLE_HERO", snapshot)).toBe("CHAR_SAMPLE");
    expect(resolveAssetId("sample_hero", snapshot)).toBeUndefined();
    expect(resolveAssetId("UNKNOWN", snapshot)).toBeUndefined();
    expect(snapshot.aliases[0]?.source).toBe("both");
    expect(snapshot.warnings.some((warning) => warning.code === "DUPLICATE_ALIAS_SOURCE")).toBe(false);
  });

  it("reports only contradictory alias targets as ALIAS_CONFLICT", async () => {
    const { root, adapter } = await openFixture();
    const registryPath = path.join(root, "assets", "registry.json");
    const registry = JSON.parse(await readFile(registryPath, "utf8")) as { assets: { aliases?: string[] }[] };
    registry.assets[1]!.aliases = ["SAMPLE_HERO"];
    await writeFile(registryPath, JSON.stringify(registry), "utf8");
    const snapshot = await adapter.open();
    expect(snapshot.warnings.some((warning) => warning.code === "DUPLICATE_ALIAS_SOURCE")).toBe(false);
    expect(snapshot.warnings.some((warning) => warning.code === "ALIAS_CONFLICT")).toBe(true);
  });

  it("selects a visual preview path from supported asset metadata only", async () => {
    const { root, adapter } = await openFixture();
    await writeFile(path.join(root, "assets", "sample.png"), Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
    const snapshot = await adapter.open();
    expect(snapshot.assets.find((asset) => asset.assetId === "CHAR_SAMPLE")?.previewPath).toBe("assets/sample.png");
    expect(snapshot.assets.find((asset) => asset.assetId === "VOICE_SAMPLE")?.previewPath).toBeNull();
  });

  it("reconciles voice registry and asset registry into one logical voice", async () => {
    const { adapter } = await openFixture();
    const snapshot = await adapter.open();
    expect(snapshot.voices).toEqual([{
      assetId: "VOICE_SAMPLE",
      status: "PROVISIONAL",
      scope: "FORM_HUMAN",
      operationalPath: "05_AUDIO/VOICES/VOICE_SAMPLE.wav",
    }]);
  });

  it("uses the asset count from the fixture and contains only relative paths", async () => {
    const { adapter } = await openFixture();
    const snapshot = await adapter.open();
    expect(snapshot.assets).toHaveLength(2);
    const serialized = JSON.stringify(snapshot);
    expect(serialized).not.toMatch(/[A-Za-z]:\\/);
    expect(serialized).not.toContain("\\\\");
  });

  it("produces deterministic snapshots", async () => {
    const { adapter } = await openFixture();
    expect(JSON.stringify(await adapter.open())).toBe(JSON.stringify(await adapter.open()));
  });

  it("warns rather than failing when optional documents are missing", async () => {
    const { root, adapter } = await openFixture();
    await rm(path.join(root, ".studio", "aliases.json"));
    await rm(path.join(root, "05_AUDIO", "VOICES", "voice-registry.json"));
    const snapshot = await adapter.open();
    expect(snapshot.warnings.filter((warning) => warning.code === "MISSING_OPTIONAL_DOCUMENT")).toHaveLength(2);
  });

  it("rejects traversal, Windows absolute paths and UNC paths at the storage boundary", async () => {
    const { storage } = await openFixture();
    const unsafe = ["../secret.txt", "..\\secret.txt", "C:\\Windows\\win.ini", "\\\\server\\share\\secret.txt"];
    for (const candidate of unsafe) {
      await expect(storage.readText(toRelativeProjectPath(candidate))).rejects.toMatchObject({ code: "PATH_ESCAPE" });
    }
  });

  it("returns typed errors for missing required paths", async () => {
    const { storage } = await openFixture();
    await expect(storage.readText(toRelativeProjectPath("missing.json"))).rejects.toBeInstanceOf(ProjectOpenError);
  });
});

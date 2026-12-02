import { createHash } from "node:crypto";
import { mkdir, readFile, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { describe, expect, it } from "vitest";
import type { ExistingNarrativeSourceReference } from "../packages/core/src/application/adopt-existing-narrative-sources.js";
import { AdoptExistingNarrativeSources } from "../packages/core/src/application/adopt-existing-narrative-sources.js";
import { LocalSourceLibrary } from "../packages/core/src/infrastructure/sources/local-source-library.js";
import { makeFixtureCopy, removeFixtureCopy } from "./helpers.js";
import { makeDocx } from "./document-fixtures.js";

describe("legacy chapter source adoption", () => {
  it("registers existing relative-path files without copying, and is idempotent", async () => {
    const project = await makeFixtureCopy();
    try {
      const chapterPath = "canon/CH001.md";
      const draftPath = "canon/CH002.docx";
      await mkdir(path.join(project, "canon"), { recursive: true });
      await writeFile(path.join(project, ...chapterPath.split("/")), "# Capítulo uno\nTexto legacy.", "utf8");
      await writeFile(path.join(project, ...draftPath.split("/")), makeDocx(["Borrador"]));
      const chapterBytes = await readFile(path.join(project, ...chapterPath.split("/")));
      const sha256 = createHash("sha256").update(chapterBytes).digest("hex");
      const operation = new AdoptExistingNarrativeSources(new LocalSourceLibrary(project, () => "2026-10-15T00:00:00.000Z"));
      const references: ExistingNarrativeSourceReference[] = [
        { identity: "CH001", displayName: "CH001", relativePath: chapterPath, status: "ACTIVE_CANON", canonStatus: "ACTIVE_CANON", activeCanon: true, recordKind: "chapter", ordinal: 1, canonManifestRelativePath: "canon/manifest.json" },
        { identity: "CH002", displayName: "CH002", relativePath: draftPath, status: "WORKING_DRAFT", canonStatus: "REVIEW_REQUIRED", activeCanon: false, recordKind: "publication_copy", ordinal: 2, canonManifestRelativePath: "canon/manifest.json" },
      ];
      expect(await operation.preview(references)).toEqual({ detected: 2, alreadyRegistered: 0, toAdopt: 2 });
      const result = await operation.execute(references, "READ_WRITE");
      expect(result).toMatchObject({ detected: 2, adopted: 2, toAdopt: 2 });
      const sources = await new LocalSourceLibrary(project).list();
      expect(sources).toHaveLength(2);
      expect(sources[0]).toMatchObject({ relativePath: chapterPath, sha256, provenance: { kind: "LEGACY_CANON_CHAPTER", legacyChapterId: "CH001", activeCanon: true, ordinal: 1, canonManifestRelativePath: "canon/manifest.json" } });
      expect(sources[0]!.relativePath).not.toContain(project);
      expect(sources[1]).toMatchObject({ relativePath: draftPath, provenance: { legacyStatus: "WORKING_DRAFT", legacyCanonStatus: "REVIEW_REQUIRED", activeCanon: false, recordKind: "publication_copy" }, extraction: { status: "READY" } });
      expect(await readFile(path.join(project, ...chapterPath.split("/")))).toEqual(chapterBytes);
      expect(await stat(path.join(project, "00_SOURCES", "originals")).then(() => true, () => false)).toBe(false);
      expect(await operation.preview(references)).toEqual({ detected: 2, alreadyRegistered: 2, toAdopt: 0 });
      expect((await operation.execute(references, "READ_WRITE")).adopted).toBe(0);
      expect(() => operation.execute(references, "READ_ONLY")).toThrowError(expect.objectContaining({ name: "ExistingNarrativeSourceAdoptionError", code: "READ_ONLY" }));
    } finally { await removeFixtureCopy(project); }
  });

  it.each([
    ["absolute paths", "C:/outside/chapter.md"],
    ["parent traversal", "../outside/chapter.md"],
    ["empty path segments", "canon//chapter.md"],
    ["unsupported extensions", "canon/chapter.html"],
  ])("rejects unsafe or unsupported references (%s)", async (_label, relativePath) => {
    const project = await makeFixtureCopy();
    try {
      const library = new LocalSourceLibrary(project);
      const operation = new AdoptExistingNarrativeSources(library);
      await expect(operation.preview([{ identity: "CH_BAD", displayName: "Chapter", relativePath, status: "DRAFT", canonStatus: "DRAFT", activeCanon: false, recordKind: "chapter", ordinal: 1, canonManifestRelativePath: "canon/manifest.json" }])).rejects.toMatchObject({ name: "SourceLibraryError" });
      expect(await library.list()).toEqual([]);
    } finally { await removeFixtureCopy(project); }
  });

  it("returns a controlled error when a manifest chapter file is missing", async () => {
    const project = await makeFixtureCopy();
    try {
      const operation = new AdoptExistingNarrativeSources(new LocalSourceLibrary(project));
      await expect(operation.preview([{ identity: "CH404", displayName: "Missing", relativePath: "canon/missing.md", status: "DRAFT", canonStatus: "DRAFT", activeCanon: false, recordKind: "chapter", ordinal: 1, canonManifestRelativePath: "canon/manifest.json" }])).rejects.toMatchObject({ code: "LEGACY_CHAPTER_MISSING" });
    } finally { await removeFixtureCopy(project); }
  });

  it("uses the same deterministic source ID when the same reference is adopted in another session", async () => {
    const project = await makeFixtureCopy();
    try {
      await mkdir(path.join(project, "canon"), { recursive: true });
      await writeFile(path.join(project, "canon", "stable.md"), "Stable chapter");
      const reference: ExistingNarrativeSourceReference = { identity: "A-1", displayName: "Chapter", relativePath: "canon/stable.md", status: "DRAFT", canonStatus: "DRAFT", activeCanon: false, recordKind: "chapter", ordinal: 1, canonManifestRelativePath: "canon/manifest.json" };
      const first = new AdoptExistingNarrativeSources(new LocalSourceLibrary(project));
      const firstId = (await first.execute([reference], "READ_WRITE")).sourceIds[0];
      const second = new AdoptExistingNarrativeSources(new LocalSourceLibrary(project));
      expect((await second.execute([reference], "READ_WRITE")).sourceIds).toEqual([]);
      expect((await new LocalSourceLibrary(project).list())[0]?.sourceId).toBe(firstId);
    } finally { await removeFixtureCopy(project); }
  });
});

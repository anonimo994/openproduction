import { mkdtemp, readFile, rm, writeFile, mkdir } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createNativeWorkingCopy } from "../packages/core/src/infrastructure/storage/create-native-working-copy.js";
import { detectProjectKind } from "../packages/core/src/infrastructure/project-kind.js";
import { makeLegacyFixtureCopy, removeFixtureCopy } from "./helpers.js";

const roots: string[] = [];
afterEach(async () => { await Promise.all(roots.splice(0).map(removeFixtureCopy)); });

describe("legacy to native working copy", () => {
  it("verifies a byte-preserving copy, promotes only the destination, and leaves legacy source unchanged", async () => {
    const parent = await mkdtemp(path.join(os.tmpdir(), "vertoria-working-copy-test-")); roots.push(parent);
    const source = await makeLegacyFixtureCopy(parent);
    const originalManifest = await readFile(path.join(source, "project.sds.json"));
    const originalCanon = await readFile(path.join(source, "canon", "manifest.json"));
    const result = await createNativeWorkingCopy(source, parent, "Editable Fixture");
    expect(result.projectRoot).toBe(path.join(parent, "Editable Fixture"));
    expect(await detectProjectKind(result.projectRoot)).toBe("NATIVE_VERTORIA");
    expect(await readFile(path.join(source, "project.sds.json"))).toEqual(originalManifest);
    expect(await readFile(path.join(source, "canon", "manifest.json"))).toEqual(originalCanon);
    expect(JSON.parse(await readFile(path.join(result.projectRoot, "project.sds.json"), "utf8")).project_id).toBeTruthy();
    expect(await readFile(path.join(result.projectRoot, "canon", "manifest.json"))).toEqual(originalCanon);
  });

  it("aborts when destination exists and rejects a native source", async () => {
    const parent = await mkdtemp(path.join(os.tmpdir(), "vertoria-working-copy-test-")); roots.push(parent);
    const source = await makeLegacyFixtureCopy(parent);
    const existing = path.join(parent, "Already Here"); await mkdir(existing); await writeFile(path.join(existing, "keep.txt"), "keep");
    await expect(createNativeWorkingCopy(source, parent, "Already Here")).rejects.toThrow(/already exists/i);
    expect(await readFile(path.join(existing, "keep.txt"), "utf8")).toBe("keep");
    const native = await makeLegacyFixtureCopy(parent);
    const manifest = JSON.parse(await readFile(path.join(native, "project.sds.json"), "utf8")); manifest.project_id = "native-fixture";
    await writeFile(path.join(native, "project.sds.json"), JSON.stringify(manifest));
    await expect(createNativeWorkingCopy(native, parent, "Should Not Create")).rejects.toThrow(/legacy SDS/i);
    await expect(readFile(path.join(parent, "Should Not Create"))).rejects.toMatchObject({ code: "ENOENT" });
  });
});

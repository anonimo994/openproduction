import { lstat, mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { copyProjectTree, inventoryProjectTree, rebaseContainedProjectLink } from "../packages/core/src/infrastructure/storage/project-tree.js";

const roots: string[] = [];
afterEach(async () => Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true }))));

async function testRoot(): Promise<string> {
  const root = await mkdtemp(path.join(os.tmpdir(), "vertoria-project-tree-"));
  roots.push(root);
  return root;
}

async function createDirectoryLink(target: string, linkPath: string): Promise<void> {
  await mkdir(path.dirname(linkPath), { recursive: true });
  await symlink(target, linkPath, process.platform === "win32" ? "junction" : "dir");
}

describe("project tree reparse point policy", () => {
  it("never traverses or copies an external target under legacy tooling and records the omission", async () => {
    const temp = await testRoot();
    const source = path.join(temp, "source");
    const outside = path.join(temp, "external-python");
    const destination = path.join(temp, "working-copy");
    await mkdir(path.join(source, "00_MIGRACION", "AUDIT", ".vision-tools", "bin"), { recursive: true });
    await mkdir(outside);
    await writeFile(path.join(outside, "sentinel.bin"), Buffer.from([0, 255, 17, 42]));
    await writeFile(path.join(source, "manifest-copy.bin"), Buffer.from([3, 2, 1]));
    await createDirectoryLink(outside, path.join(source, "00_MIGRACION", "AUDIT", ".vision-tools", "bin", "external"));

    const inventory = await inventoryProjectTree(source);
    const link = inventory.reparsePoints[0]!;
    expect(link).toMatchObject({ containment: "EXTERNAL", category: "LEGACY_TOOLING", runtimeReferenced: false, classification: "NON_RUNTIME_LEGACY_LINK" });
    expect(inventory.regularFiles.map((file) => file.relativePath)).not.toContain("00_MIGRACION/AUDIT/.vision-tools/bin/external/sentinel.bin");

    const report = await copyProjectTree(source, destination);
    expect(report.linksOmitted).toEqual(["00_MIGRACION/AUDIT/.vision-tools/bin/external"]);
    expect(report.regularFilesCopied).toBe(1);
    await expect(lstat(path.join(destination, "00_MIGRACION", "AUDIT", ".vision-tools", "bin", "external"))).rejects.toMatchObject({ code: "ENOENT" });
    await expect(readFile(path.join(destination, "00_MIGRACION", "AUDIT", ".vision-tools", "bin", "external", "sentinel.bin"))).rejects.toMatchObject({ code: "ENOENT" });
    expect(await readFile(path.join(outside, "sentinel.bin"))).toEqual(Buffer.from([0, 255, 17, 42]));
  });

  it("rebases an internal directory link to the equivalent target inside the destination", async () => {
    const temp = await testRoot();
    const source = path.join(temp, "source");
    const destination = path.join(temp, "destination");
    const sourceTarget = path.join(source, "internal", "library");
    const sourceLink = path.join(source, "internal", "shortcut");
    await mkdir(sourceTarget, { recursive: true });
    await writeFile(path.join(sourceTarget, "payload.bin"), Buffer.from([0, 255, 128, 4]));
    await createDirectoryLink(sourceTarget, sourceLink);

    const report = await copyProjectTree(source, destination);
    expect(report.linksRebased).toEqual(["internal/shortcut"]);
    const destinationLink = path.join(destination, "internal", "shortcut");
    const actualTarget = await realpath(destinationLink);
    expect(actualTarget).toBe(await realpath(path.join(destination, "internal", "library")));
    expect(actualTarget).not.toContain(path.resolve(source));
    expect(await readFile(path.join(destinationLink, "payload.bin"))).toEqual(Buffer.from([0, 255, 128, 4]));

    const plan = rebaseContainedProjectLink(destination, "internal/shortcut", "internal/library");
    expect(path.resolve(destination, plan.linkPath)).toBe(destinationLink);
    expect(path.resolve(path.dirname(path.resolve(destination, plan.linkPath)), plan.relativeTarget)).toBe(path.join(destination, "internal", "library"));
    expect(JSON.stringify(plan)).not.toContain(path.resolve(source));
  });

  it("rejects external links in project content before creating a destination", async () => {
    const temp = await testRoot();
    const source = path.join(temp, "source");
    const outside = path.join(temp, "outside");
    const destination = path.join(temp, "destination");
    await mkdir(source);
    await mkdir(outside);
    await writeFile(path.join(outside, "private.txt"), "outside");
    await createDirectoryLink(outside, path.join(source, "shared"));
    const link = (await inventoryProjectTree(source)).reparsePoints[0]!;
    expect(link.classification).toBe("UNSAFE_EXTERNAL_LINK");
    await expect(copyProjectTree(source, destination)).rejects.toThrow("Unsafe or unresolved project reparse points");
    await expect(lstat(destination)).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("does not omit a legacy-location link when a runtime manifest references it", async () => {
    const temp = await testRoot();
    const source = path.join(temp, "source");
    const outside = path.join(temp, "toolchain");
    const destination = path.join(temp, "destination");
    const linkPath = "00_MIGRACION/AUDIT/.vision-tools/toolchain";
    await mkdir(path.join(source, "00_MIGRACION", "AUDIT", ".vision-tools"), { recursive: true });
    await mkdir(outside);
    await writeFile(path.join(source, "project.sds.json"), JSON.stringify({ note: linkPath }));
    await createDirectoryLink(outside, path.join(source, ...linkPath.split("/")));
    const link = (await inventoryProjectTree(source)).reparsePoints[0]!;
    expect(link).toMatchObject({ category: "LEGACY_TOOLING", runtimeReferenced: true, classification: "UNSAFE_EXTERNAL_LINK" });
    await expect(copyProjectTree(source, destination)).rejects.toThrow("Unsafe or unresolved project reparse points");
    await expect(lstat(destination)).rejects.toMatchObject({ code: "ENOENT" });
  });
});

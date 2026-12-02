import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { copyFile, lstat, mkdir, readFile, readdir, readlink, realpath, rm, symlink } from "node:fs/promises";
import path from "node:path";

export type ProjectLinkContainment = "INTERNAL" | "EXTERNAL" | "UNRESOLVED";
export type ProjectLinkClassification = "CONTAINED_INTERNAL_LINK" | "NON_RUNTIME_LEGACY_LINK" | "UNSAFE_EXTERNAL_LINK" | "UNRESOLVED_LINK";
export type ProjectLinkCategory = "MIGRATION_HISTORY" | "ARCHIVE" | "LEGACY_TOOLING" | "PROJECT_CONTENT";

export type ProjectRegularFile = { relativePath: string; size: number; sha256: string };
export type ProjectReparsePoint = {
  relativePath: string;
  type: "SYMLINK" | "REPARSE_POINT";
  rawTarget: string | null;
  resolvedTarget: string | null;
  containment: ProjectLinkContainment;
  category: ProjectLinkCategory;
  runtimeReferenced: boolean;
  classification: ProjectLinkClassification;
  targetIsDirectory: boolean | null;
};
export type ProjectTreeInventory = {
  root: string;
  regularFiles: ProjectRegularFile[];
  directories: string[];
  reparsePoints: ProjectReparsePoint[];
  totalBytes: number;
};

const runtimeManifestPaths = [
  "project.sds.json",
  ".studio/aliases.json",
  "01_CANON/CANON-MANIFEST.json",
  "02_ASSETS/asset-registry.json",
  "05_AUDIO/VOICES/voice-registry.json",
];

/** Inventories regular files and reparse points separately; never traverses a reparse point. */
export async function inventoryProjectTree(projectRoot: string): Promise<ProjectTreeInventory> {
  const root = await realpath(projectRoot);
  const runtimeManifestSet = new Set(runtimeManifestPaths.map((entry) => entry.toLocaleLowerCase("en-US")));
  const runtimeManifestText: string[] = [];
  const regularFiles: ProjectRegularFile[] = [];
  const directories: string[] = [];
  const reparsePoints: ProjectReparsePoint[] = [];
  let totalBytes = 0;

  async function walk(directory: string, relativeDirectory = ""): Promise<void> {
    const entries = await readdir(directory, { withFileTypes: true });
    entries.sort((a, b) => compareText(a.name, b.name));
    for (const entry of entries) {
      const relativePath = relativeDirectory ? `${relativeDirectory}/${entry.name}` : entry.name;
      const absolutePath = path.join(directory, entry.name);
      const info = await lstat(absolutePath);
      const isReparsePoint = info.isSymbolicLink() || (((info as typeof info & { attributes?: number }).attributes ?? 0) & 0x400) !== 0;
      if (isReparsePoint) {
        const rawTarget = await readlink(absolutePath).catch(() => null);
        const category = classifyLocation(relativePath);
        const resolution = rawTarget === null
          ? { containment: "UNRESOLVED" as const, resolvedTarget: null, targetIsDirectory: null }
          : await resolveLinkWithoutFollowing(absolutePath, rawTarget, root, new Set());
        reparsePoints.push({
          relativePath,
          type: info.isSymbolicLink() ? "SYMLINK" : "REPARSE_POINT",
          rawTarget,
          resolvedTarget: resolution.resolvedTarget,
          containment: resolution.containment,
          category,
          runtimeReferenced: false,
          classification: "UNRESOLVED_LINK",
          targetIsDirectory: resolution.targetIsDirectory,
        });
      } else if (info.isDirectory()) {
        directories.push(relativePath);
        await walk(absolutePath, relativePath);
      } else if (info.isFile()) {
        const hash = createHash("sha256");
        for await (const chunk of createReadStream(absolutePath)) hash.update(chunk as Buffer);
        regularFiles.push({ relativePath, size: info.size, sha256: hash.digest("hex") });
        totalBytes += info.size;
        if (runtimeManifestSet.has(relativePath.replaceAll("\\", "/").toLocaleLowerCase("en-US"))) {
          runtimeManifestText.push((await readFile(absolutePath, "utf8")).replaceAll("\\", "/").toLocaleLowerCase("en-US"));
        }
      } else {
        throw new Error(`Unsupported filesystem entry in project tree: ${relativePath}`);
      }
    }
  }

  await walk(root);
  for (const link of reparsePoints) {
    const normalizedRelativePath = link.relativePath.replaceAll("\\", "/").toLocaleLowerCase("en-US");
    link.runtimeReferenced = runtimeManifestText.some((text) => text.includes(normalizedRelativePath));
    link.classification = link.containment === "INTERNAL"
      ? "CONTAINED_INTERNAL_LINK"
      : link.containment === "EXTERNAL" && isLegacyLocation(link.category) && !link.runtimeReferenced
        ? "NON_RUNTIME_LEGACY_LINK"
        : link.containment === "EXTERNAL" ? "UNSAFE_EXTERNAL_LINK" : "UNRESOLVED_LINK";
  }
  return { root, regularFiles, directories, reparsePoints, totalBytes };
}

export type RebasedProjectLink = { linkPath: string; targetPath: string; relativeTarget: string };

/** Computes a destination-relative target for a known contained link; source-root paths cannot leak into it. */
export function rebaseContainedProjectLink(
  destinationRoot: string,
  linkRelativePath: string,
  targetRelativePath: string,
): RebasedProjectLink {
  const root = path.resolve(destinationRoot);
  const linkPath = resolveRelativeInside(root, linkRelativePath);
  const targetPath = resolveRelativeInside(root, targetRelativePath);
  const relativeTarget = path.relative(path.dirname(linkPath), targetPath) || ".";
  return {
    linkPath: toPortableRelative(root, linkPath),
    targetPath: toPortableRelative(root, targetPath),
    relativeTarget: relativeTarget.replaceAll("\\", "/"),
  };
}

export type ProjectTreeCopyReport = {
  regularFilesCopied: number;
  regularBytesCopied: number;
  linksRebased: string[];
  linksOmitted: string[];
};

/** Copies regular files byte-for-byte, rebases contained links, and omits only classified non-runtime legacy links. */
export async function copyProjectTree(sourceRoot: string, destinationRoot: string): Promise<ProjectTreeCopyReport> {
  const inventory = await inventoryProjectTree(sourceRoot);
  const rejected = inventory.reparsePoints.filter((link) => !["CONTAINED_INTERNAL_LINK", "NON_RUNTIME_LEGACY_LINK"].includes(link.classification));
  if (rejected.length) throw new Error(`Unsafe or unresolved project reparse points: ${rejected.map((link) => link.relativePath).join(", ")}`);

  const source = inventory.root;
  const destination = path.resolve(destinationRoot);
  if (isInside(source, destination) || isInside(destination, source)) throw new Error("Project copy source and destination must not contain one another");
  try { await lstat(destination); throw new Error("Project copy destination already exists"); }
  catch (error) { if (!isNodeError(error) || error.code !== "ENOENT") throw error; }
  await mkdir(path.dirname(destination), { recursive: true });
  await mkdir(destination);

  const linksRebased: string[] = [];
  const linksOmitted: string[] = [];
  try {
    for (const relativeDirectory of inventory.directories.sort((a, b) => depth(a) - depth(b))) {
      await mkdir(resolveRelativeInside(destination, relativeDirectory), { recursive: true });
    }
    for (const file of inventory.regularFiles) {
      const sourcePath = resolveRelativeInside(source, file.relativePath);
      const targetPath = resolveRelativeInside(destination, file.relativePath);
      await mkdir(path.dirname(targetPath), { recursive: true });
      const current = await lstat(sourcePath);
      if (!current.isFile() || current.isSymbolicLink()) throw new Error(`Source entry changed after inventory: ${file.relativePath}`);
      await copyFile(sourcePath, targetPath);
    }
    for (const link of inventory.reparsePoints) {
      if (link.classification === "NON_RUNTIME_LEGACY_LINK") {
        linksOmitted.push(link.relativePath);
        continue;
      }
      const targetRelativePath = path.relative(source, link.resolvedTarget!).replaceAll("\\", "/");
      const rebased = rebaseContainedProjectLink(destination, link.relativePath, targetRelativePath);
      const outputPath = resolveRelativeInside(destination, rebased.linkPath);
      const destinationTarget = resolveRelativeInside(destination, targetRelativePath);
      await mkdir(path.dirname(outputPath), { recursive: true });
      const targetForSymlink = link.targetIsDirectory ? destinationTarget : rebased.relativeTarget;
      await symlink(targetForSymlink, outputPath, link.targetIsDirectory ? "junction" : "file");
      linksRebased.push(link.relativePath);
    }
    return { regularFilesCopied: inventory.regularFiles.length, regularBytesCopied: inventory.totalBytes, linksRebased, linksOmitted };
  } catch (error) {
    await rm(destination, { recursive: true, force: true }).catch(() => undefined);
    throw error;
  }
}

async function resolveLinkWithoutFollowing(
  linkPath: string,
  rawTarget: string,
  root: string,
  visited: Set<string>,
): Promise<{ containment: ProjectLinkContainment; resolvedTarget: string | null; targetIsDirectory: boolean | null }> {
  const key = path.resolve(linkPath).toLocaleLowerCase("en-US");
  if (visited.has(key) || visited.size >= 32) return { containment: "UNRESOLVED", resolvedTarget: null, targetIsDirectory: null };
  visited.add(key);
  if (path.posix.isAbsolute(rawTarget) && path.sep === "\\") {
    return { containment: "EXTERNAL", resolvedTarget: rawTarget, targetIsDirectory: null };
  }
  const target = path.resolve(path.dirname(linkPath), rawTarget);
  if (!isInside(root, target)) return { containment: "EXTERNAL", resolvedTarget: target, targetIsDirectory: null };
  const relative = path.relative(root, target).split(path.sep).filter(Boolean);
  let current = root;
  for (let index = 0; index < relative.length; index++) {
    current = path.join(current, relative[index]!);
    let info;
    try { info = await lstat(current); }
    catch { return { containment: "UNRESOLVED", resolvedTarget: null, targetIsDirectory: null }; }
    const isReparsePoint = info.isSymbolicLink() || (((info as typeof info & { attributes?: number }).attributes ?? 0) & 0x400) !== 0;
    if (isReparsePoint) {
      if (index !== relative.length - 1) return { containment: "UNRESOLVED", resolvedTarget: null, targetIsDirectory: null };
      const chainedTarget = await readlink(current).catch(() => null);
      return chainedTarget === null
        ? { containment: "UNRESOLVED", resolvedTarget: null, targetIsDirectory: null }
        : resolveLinkWithoutFollowing(current, chainedTarget, root, visited);
    }
    if (index < relative.length - 1 && !info.isDirectory()) return { containment: "UNRESOLVED", resolvedTarget: null, targetIsDirectory: null };
    if (index === relative.length - 1) return { containment: "INTERNAL", resolvedTarget: target, targetIsDirectory: info.isDirectory() };
  }
  return { containment: "INTERNAL", resolvedTarget: root, targetIsDirectory: true };
}

function classifyLocation(relativePath: string): ProjectLinkCategory {
  const normalized = relativePath.replaceAll("\\", "/").toLocaleLowerCase("en-US");
  if (normalized.includes("/.vision-tools/") || normalized.startsWith(".vision-tools/")) return "LEGACY_TOOLING";
  if (normalized.startsWith("00_migracion/")) return "MIGRATION_HISTORY";
  if (normalized.startsWith("99_archive/") || normalized.includes("/99_archive/")) return "ARCHIVE";
  return "PROJECT_CONTENT";
}

function isLegacyLocation(category: ProjectLinkCategory): boolean {
  return category === "MIGRATION_HISTORY" || category === "ARCHIVE" || category === "LEGACY_TOOLING";
}

function resolveRelativeInside(root: string, relativePath: string): string {
  const normalized = relativePath.replaceAll("\\", "/");
  if (!normalized || path.posix.isAbsolute(normalized) || path.win32.isAbsolute(relativePath) || normalized.split("/").some((part) => part === ".." || part === "")) {
    throw new Error(`Unsafe project-relative path: ${relativePath}`);
  }
  const target = path.resolve(root, ...normalized.split("/"));
  if (!isInside(root, target)) throw new Error(`Project-relative path escaped its root: ${relativePath}`);
  return target;
}

function toPortableRelative(root: string, absolute: string): string {
  const relative = path.relative(root, absolute);
  if (!relative || !isInside(root, absolute)) throw new Error("Project link path must resolve below its root");
  return relative.replaceAll("\\", "/");
}

function isInside(root: string, candidate: string): boolean {
  const relative = path.relative(path.resolve(root), path.resolve(candidate));
  return relative === "" || (!relative.startsWith(`..${path.sep}`) && relative !== ".." && !path.isAbsolute(relative));
}

function depth(value: string): number { return value.split(/[\\/]/).length; }
function compareText(left: string, right: string): number { return left < right ? -1 : left > right ? 1 : 0; }
function isNodeError(error: unknown): error is NodeJS.ErrnoException { return error instanceof Error && "code" in error; }

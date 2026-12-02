import { randomUUID } from "node:crypto";
import { lstat, open, readFile, rename, rm, stat } from "node:fs/promises";
import path from "node:path";
import { validateFolderName } from "../../application/create-project.js";
import { projectManifestSchema } from "../sds/schemas.js";
import { copyProjectTree, inventoryProjectTree } from "./project-tree.js";
import { detectProjectKind } from "../project-kind.js";

export type NativeWorkingCopyResult = { projectRoot: string; projectId: string; displayName: string };

/** Copies a validated legacy SDS tree into a new destination and promotes only that copy. */
export async function createNativeWorkingCopy(sourceRoot: string, destinationParent: string, folderName: string): Promise<NativeWorkingCopyResult> {
  validateFolderName(folderName);
  if (!path.isAbsolute(sourceRoot) || !path.isAbsolute(destinationParent)) throw new Error("Source and destination parent must be absolute paths.");
  const source = await stat(sourceRoot);
  const parent = await stat(destinationParent);
  if (!source.isDirectory() || !parent.isDirectory()) throw new Error("Source and destination parent must be existing directories.");
  if (await detectProjectKind(sourceRoot) !== "LEGACY_SDS") throw new Error("Only a supported legacy SDS project can be copied.");
  const root = path.join(path.resolve(destinationParent), folderName);
  const before = await inventoryProjectTree(sourceRoot);
  await copyProjectTree(sourceRoot, root);
  try {
    const after = await inventoryProjectTree(root);
    const originalFiles = before.regularFiles;
    const copiedFiles = after.regularFiles;
    if (originalFiles.length !== copiedFiles.length || originalFiles.some((file, index) => {
      const copied = copiedFiles[index];
      return !copied || file.relativePath !== copied.relativePath || file.size !== copied.size || file.sha256 !== copied.sha256;
    })) throw new Error("Copied project files did not pass SHA-256 verification.");

    const manifestPath = path.join(root, "project.sds.json");
    const current = await lstat(manifestPath);
    if (!current.isFile() || current.isSymbolicLink()) throw new Error("Copied project manifest is not a regular file.");
    const manifest = projectManifestSchema.parse(JSON.parse(await readFile(manifestPath, "utf8")));
    const promoted = projectManifestSchema.parse({ ...manifest, project_id: randomUUID() });
    const tempPath = path.join(root, `.project.sds.${randomUUID()}.tmp`);
    const handle = await open(tempPath, "wx");
    try { await handle.writeFile(`${JSON.stringify(promoted, null, 2)}\n`, "utf8"); await handle.sync(); }
    finally { await handle.close(); }
    await rename(tempPath, manifestPath);
    if (await detectProjectKind(root) !== "NATIVE_VERTORIA") throw new Error("Working copy promotion did not validate as a native Vertoria project.");
    return { projectRoot: root, projectId: promoted.project_id!, displayName: promoted.project_name };
  } catch (error) {
    await rm(root, { recursive: true, force: true });
    throw error;
  }
}

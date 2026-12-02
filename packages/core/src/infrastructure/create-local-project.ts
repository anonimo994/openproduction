import { lstat, mkdir, open, rename, rmdir, stat, unlink } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import { ProjectCreationError } from "../application/errors.js";
import { validateFolderName } from "../application/create-project.js";
import type { CreatedProject, ProjectCreator, CreateProjectCommand } from "../application/ports/project-creator.js";
import { aliasesSchema, assetRegistrySchema, canonManifestSchema, projectManifestSchema, voiceRegistrySchema } from "./sds/schemas.js";

const directories = ["canon", "assets", "episodes", "opening", "audio", "archive", ".studio", "05_AUDIO", "05_AUDIO/VOICES"];
const documents = [
  "project.sds.json",
  "canon/manifest.json",
  "assets/registry.json",
  ".studio/aliases.json",
  "05_AUDIO/VOICES/voice-registry.json",
];

/** Creates a new SDS 1.0 root in a sibling staging directory and commits it by same-parent rename. */
export class LocalProjectCreator implements ProjectCreator {
  async create(command: CreateProjectCommand): Promise<CreatedProject> {
    validateFolderName(command.folderName);
    if (!path.isAbsolute(command.parentDirectory)) {
      throw new ProjectCreationError("INVALID_PARENT_DIRECTORY", "The parent directory must be an absolute path.");
    }

    let parent: string;
    try {
      // The project folder is always a validated single child name; resolve the selected
      // parent lexically and let the filesystem follow a user-selected parent junction.
      parent = path.resolve(command.parentDirectory);
      if (!(await stat(parent)).isDirectory()) throw new Error("not a directory");
    } catch (cause) {
      throw new ProjectCreationError("INVALID_PARENT_DIRECTORY", "The selected parent directory does not exist or is not a directory.", { cause });
    }

    const projectRoot = path.join(parent, command.folderName);
    if (await pathExists(projectRoot)) throw alreadyExists();

    const stageName = `.vertoria-create-${command.projectId}`;
    const stagingRoot = path.join(parent, stageName);
    try {
      await mkdir(stagingRoot);
    } catch (cause) {
      throw new ProjectCreationError("PROJECT_CREATION_FAILED", "Could not reserve a private staging directory for project creation.", { cause });
    }

    let committed = false;
    try {
      for (const directory of directories) await mkdir(path.join(stagingRoot, ...directory.split("/")), { recursive: true });
      const projectManifest = {
        project_name: command.displayName,
        project_id: command.projectId,
        project_root_strategy: "RELATIVE",
        schema_version: "1.0",
        canon_manifest: "canon/manifest.json",
        asset_registry: "assets/registry.json",
        episodes_root: "episodes",
        opening_root: "opening",
        audio_root: "audio",
        archive_root: "archive",
        created_at: command.createdAt,
      };
      const content = new Map<string, unknown>([
        ["project.sds.json", projectManifest],
        ["canon/manifest.json", { schema_version: "1.0", chapters: [], publication_copies: [] }],
        ["assets/registry.json", { schema_version: "1.0", provider_agnostic: true, assets: [] }],
        [".studio/aliases.json", { asset_aliases: {}, voice_assets: {} }],
        ["05_AUDIO/VOICES/voice-registry.json", { schema_version: "1.0", voices: [] }],
      ]);
      const validators = new Map<string, z.ZodType>([
        ["project.sds.json", projectManifestSchema],
        ["canon/manifest.json", canonManifestSchema],
        ["assets/registry.json", assetRegistrySchema],
        [".studio/aliases.json", aliasesSchema],
        ["05_AUDIO/VOICES/voice-registry.json", voiceRegistrySchema],
      ]);
      for (const [relativePath, value] of content) {
        const validation = validators.get(relativePath)!.safeParse(value);
        if (!validation.success) throw new Error(`Generated SDS document failed validation: ${relativePath}`);
        await writeExclusive(path.join(stagingRoot, ...relativePath.split("/")), `${JSON.stringify(value, null, 2)}\n`);
      }
      if (await pathExists(projectRoot)) throw alreadyExists();
      await rename(stagingRoot, projectRoot);
      committed = true;
      return { projectRoot, projectId: command.projectId, displayName: command.displayName, createdAt: command.createdAt };
    } catch (cause) {
      if (cause instanceof ProjectCreationError) throw cause;
      if (isAlreadyExistsError(cause)) throw alreadyExists();
      throw new ProjectCreationError("PROJECT_CREATION_FAILED", "Project creation failed; no existing destination was changed.", { cause });
    } finally {
      if (!committed) await cleanupOwnedStaging(stagingRoot);
    }
  }
}

async function writeExclusive(filePath: string, text: string): Promise<void> {
  const handle = await open(filePath, "wx");
  try {
    await handle.writeFile(text, { encoding: "utf8" });
    await handle.sync();
  } finally {
    await handle.close();
  }
}

async function pathExists(target: string): Promise<boolean> {
  try { await lstat(target); return true; }
  catch (error) { if (isNodeError(error) && error.code === "ENOENT") return false; throw error; }
}

async function cleanupOwnedStaging(root: string): Promise<void> {
  // Remove only known files and directories created by this transaction; never recursively delete a path.
  for (const relativePath of [...documents].reverse()) {
    await unlink(path.join(root, ...relativePath.split("/"))).catch(() => undefined);
  }
  for (const relativePath of [...directories].reverse()) {
    await rmdir(path.join(root, ...relativePath.split("/"))).catch(() => undefined);
  }
  await rmdir(root).catch(() => undefined);
}

function alreadyExists(): ProjectCreationError {
  return new ProjectCreationError("PROJECT_ALREADY_EXISTS", "That folder already exists. Choose another folder or open the existing project.");
}

function isAlreadyExistsError(error: unknown): boolean {
  return isNodeError(error) && ["EEXIST", "ENOTEMPTY", "EISDIR"].includes(error.code ?? "");
}

function isNodeError(error: unknown): error is NodeJS.ErrnoException {
  return error instanceof Error && "code" in error;
}

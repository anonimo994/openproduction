import { access, lstat, mkdir as fsMkdir, open, readFile, readdir, realpath, rename, rm, stat } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import path from "node:path";
import { ProjectOpenError } from "../../application/errors.js";
import type { WritableProjectStorage, ProjectFileStat } from "../../application/ports/project-storage.js";
import { toRelativeProjectPath, type RelativeProjectPath } from "../../domain/model.js";

export class LocalProjectStorage implements WritableProjectStorage {
  private readonly rootPath: string;

  constructor(projectRoot: string) {
    this.rootPath = path.resolve(projectRoot);
  }

  async readText(relativePath: RelativeProjectPath): Promise<string> {
    const target = await this.resolveExisting(relativePath);
    try {
      return await readFile(target, { encoding: "utf8" });
    } catch (error) {
      throw this.storageError("Could not read project file", relativePath, error);
    }
  }

  async readBytes(relativePath: RelativeProjectPath): Promise<Uint8Array> {
    const target = await this.resolveExisting(relativePath);
    try {
      return await readFile(target);
    } catch (error) {
      throw this.storageError("Could not read project file", relativePath, error);
    }
  }

  async exists(relativePath: RelativeProjectPath): Promise<boolean> {
    const target = await this.resolveLexical(relativePath);
    try {
      await access(target);
      await this.assertRealPathInsideRoot(target, relativePath);
      return true;
    } catch (error) {
      if (isNodeError(error) && error.code === "ENOENT") return false;
      throw error;
    }
  }

  async list(relativePath: RelativeProjectPath): Promise<RelativeProjectPath[]> {
    const target = await this.resolveExisting(relativePath);
    try {
      const entries = await readdir(target, { withFileTypes: true });
      return entries
        .map((entry) => toRelativeProjectPath(path.posix.join(relativePath.replaceAll("\\", "/"), entry.name)))
        .sort((left, right) => left.localeCompare(right));
    } catch (error) {
      throw this.storageError("Could not list project directory", relativePath, error);
    }
  }

  async stat(relativePath: RelativeProjectPath): Promise<ProjectFileStat> {
    const target = await this.resolveExisting(relativePath);
    try {
      const info = await stat(target);
      return {
        size: info.size,
        modifiedAt: info.mtime,
        isFile: info.isFile(),
        isDirectory: info.isDirectory(),
      };
    } catch (error) {
      throw this.storageError("Could not inspect project path", relativePath, error);
    }
  }

  async mkdir(relativePath: RelativeProjectPath): Promise<void> {
    const target = await this.resolveLexical(relativePath);
    const normalized = relativePath.replaceAll("\\", "/").split("/").filter(Boolean);
    let current = this.rootPath;
    try {
      const realRoot = await realpath(this.rootPath);
      for (const part of normalized) {
        current = path.join(current, part);
        try {
          await fsMkdir(current);
        } catch (error) {
          if (!isNodeError(error) || error.code !== "EEXIST") throw error;
        }
        const realCurrent = await realpath(current);
        if (!isPathInside(realRoot, realCurrent)) {
          throw new ProjectOpenError("PATH_ESCAPE", `Directory resolves outside project root: ${relativePath}`, relativePath);
        }
        if (!(await stat(realCurrent)).isDirectory()) {
          throw new ProjectOpenError("PROJECT_STORAGE_ERROR", `Path is not a directory: ${relativePath}`, relativePath);
        }
      }
      if (current !== target && normalized.length > 0) {
        throw new ProjectOpenError("PROJECT_STORAGE_ERROR", `Could not create requested directory: ${relativePath}`, relativePath);
      }
    } catch (error) {
      if (error instanceof ProjectOpenError) throw error;
      throw this.storageError("Could not create project directory", relativePath, error);
    }
  }

  async writeTextAtomic(relativePath: RelativeProjectPath, text: string): Promise<void> {
    await this.writeAtomic(relativePath, text);
  }

  async writeBytesAtomic(relativePath: RelativeProjectPath, bytes: Uint8Array): Promise<void> {
    await this.writeAtomic(relativePath, bytes);
  }

  private async writeAtomic(relativePath: RelativeProjectPath, contents: string | Uint8Array): Promise<void> {
    const target = await this.resolveLexical(relativePath);
    const parentPath = toRelativeProjectPath(path.posix.dirname(relativePath.replaceAll("\\", "/")));
    await this.mkdir(parentPath);
    await this.assertRealPathInsideRoot(path.dirname(target), relativePath);
    await this.assertRegularFileOrMissing(target, relativePath);

    const tempPath = `${target}.tmp-${randomUUID()}`;
    let handle: Awaited<ReturnType<typeof open>> | undefined;
    try {
      handle = await open(tempPath, "wx");
      await handle.writeFile(contents, typeof contents === "string" ? { encoding: "utf8" } : undefined);
      await handle.sync();
      await handle.close();
      handle = undefined;
      await rename(tempPath, target);
    } catch (error) {
      if (handle) await handle.close().catch(() => undefined);
      await rm(tempPath, { force: true }).catch(() => undefined);
      if (error instanceof ProjectOpenError) throw error;
      throw this.storageError("Could not atomically write project file", relativePath, error);
    }
  }

  async replaceFileAtomic(source: RelativeProjectPath, target: RelativeProjectPath): Promise<void> {
    const sourcePath = await this.resolveExisting(source);
    const targetPath = await this.resolveLexical(target);
    if (path.dirname(sourcePath) !== path.dirname(targetPath)) {
      throw new ProjectOpenError("PROJECT_STORAGE_ERROR", "Atomic replacement requires files in the same directory", target);
    }
    await this.assertRealPathInsideRoot(path.dirname(targetPath), target);
    await this.assertRegularFileOrMissing(targetPath, target);
    try {
      await rename(sourcePath, targetPath);
    } catch (error) {
      throw this.storageError("Could not atomically replace project file", target, error);
    }
  }

  private async resolveExisting(relativePath: RelativeProjectPath): Promise<string> {
    const target = await this.resolveLexical(relativePath);
    await this.assertRealPathInsideRoot(target, relativePath);
    return target;
  }

  private async assertRegularFileOrMissing(target: string, relativePath: RelativeProjectPath): Promise<void> {
    try {
      const info = await lstat(target);
      if (info.isSymbolicLink() || !info.isFile()) {
        throw new ProjectOpenError("PATH_ESCAPE", `Refusing to overwrite a non-regular file: ${relativePath}`, relativePath);
      }
      await this.assertRealPathInsideRoot(target, relativePath);
    } catch (error) {
      if (isNodeError(error) && error.code === "ENOENT") return;
      if (error instanceof ProjectOpenError) throw error;
      throw this.storageError("Could not validate project file target", relativePath, error);
    }
  }

  private async resolveLexical(relativePath: RelativeProjectPath): Promise<string> {
    const normalizedInput = relativePath.replaceAll("\\", "/");
    if (
      normalizedInput.includes("\0") ||
      path.posix.isAbsolute(normalizedInput) ||
      path.win32.isAbsolute(relativePath) ||
      /^[A-Za-z]:/.test(relativePath) ||
      normalizedInput.split("/").some((part) => part === "..")
    ) {
      throw new ProjectOpenError("PATH_ESCAPE", `Unsafe project-relative path: ${relativePath}`, relativePath);
    }

    const target = path.resolve(this.rootPath, ...normalizedInput.split("/").filter(Boolean));
    if (!isPathInside(this.rootPath, target)) {
      throw new ProjectOpenError("PATH_ESCAPE", `Path resolves outside project root: ${relativePath}`, relativePath);
    }
    return target;
  }

  private async assertRealPathInsideRoot(target: string, relativePath: RelativeProjectPath): Promise<void> {
    try {
      const [realRoot, realTarget] = await Promise.all([realpath(this.rootPath), realpath(target)]);
      if (!isPathInside(realRoot, realTarget)) {
        throw new ProjectOpenError("PATH_ESCAPE", `Path resolves outside project root: ${relativePath}`, relativePath);
      }
      const rootInfo = await lstat(realRoot);
      if (!rootInfo.isDirectory()) {
        throw new ProjectOpenError("PROJECT_STORAGE_ERROR", "Project root is not a directory");
      }
    } catch (error) {
      if (error instanceof ProjectOpenError) throw error;
      throw this.storageError("Project path does not exist or cannot be resolved", relativePath, error);
    }
  }

  private storageError(message: string, relativePath: RelativeProjectPath, cause: unknown): ProjectOpenError {
    if (cause instanceof ProjectOpenError) return cause;
    return new ProjectOpenError("PROJECT_STORAGE_ERROR", `${message}: ${relativePath}`, relativePath, {
      cause,
    });
  }
}

function isPathInside(root: string, target: string): boolean {
  const relative = path.relative(root, target);
  return relative === "" || (!relative.startsWith(`..${path.sep}`) && relative !== ".." && !path.isAbsolute(relative));
}

function isNodeError(error: unknown): error is NodeJS.ErrnoException {
  return error instanceof Error && "code" in error;
}

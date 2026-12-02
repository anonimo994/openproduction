import type { RelativeProjectPath } from "../../domain/model.js";

export type ProjectFileStat = {
  size: number;
  modifiedAt: Date;
  isFile: boolean;
  isDirectory: boolean;
};

export interface ReadableProjectStorage {
  readBytes(relativePath: RelativeProjectPath): Promise<Uint8Array>;
  readText(relativePath: RelativeProjectPath): Promise<string>;
  exists(relativePath: RelativeProjectPath): Promise<boolean>;
  list(relativePath: RelativeProjectPath): Promise<RelativeProjectPath[]>;
  stat(relativePath: RelativeProjectPath): Promise<ProjectFileStat>;
}

/** Kept as the M1A read-only port name for source compatibility. */
export interface ProjectStorage extends ReadableProjectStorage {}

export interface WritableProjectStorage extends ProjectStorage {
  writeTextAtomic(relativePath: RelativeProjectPath, text: string): Promise<void>;
  writeBytesAtomic(relativePath: RelativeProjectPath, bytes: Uint8Array): Promise<void>;
  mkdir(relativePath: RelativeProjectPath): Promise<void>;
  replaceFileAtomic(source: RelativeProjectPath, target: RelativeProjectPath): Promise<void>;
}

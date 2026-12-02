export type ProjectOpenErrorCode =
  | "UNSUPPORTED_PROJECT"
  | "PROJECT_KIND_MISMATCH"
  | "INVALID_PROJECT_MANIFEST"
  | "UNSUPPORTED_SCHEMA_VERSION"
  | "PATH_ESCAPE"
  | "MISSING_REQUIRED_MANIFEST"
  | "INVALID_REQUIRED_SCHEMA"
  | "PROJECT_STORAGE_ERROR";

export type ProjectCreationErrorCode =
  | "INVALID_PROJECT_NAME"
  | "INVALID_PARENT_DIRECTORY"
  | "INVALID_FOLDER_NAME"
  | "PROJECT_ALREADY_EXISTS"
  | "PROJECT_CREATION_FAILED";

export class ProjectCreationError extends Error {
  constructor(readonly code: ProjectCreationErrorCode, message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = "ProjectCreationError";
  }
}

export type StudioErrorCode =
  | "PROJECT_NOT_WRITABLE"
  | "INVALID_ENTITY_CODE"
  | "ENTITY_ALREADY_EXISTS"
  | "PARENT_NOT_FOUND"
  | "ENTITY_NOT_FOUND"
  | "VERSION_CONFLICT"
  | "INVALID_AUTHORITATIVE_DOCUMENT"
  | "SQLITE_PROJECTION_ERROR";

export class ProjectOpenError extends Error {
  constructor(
    readonly code: ProjectOpenErrorCode,
    message: string,
    readonly relativePath?: string,
    options?: ErrorOptions,
  ) {
    super(message, options);
    this.name = "ProjectOpenError";
  }
}

export class StudioError extends Error {
  constructor(
    readonly code: StudioErrorCode,
    message: string,
    readonly details?: Record<string, string>,
    options?: ErrorOptions,
  ) {
    super(message, options);
    this.name = "StudioError";
  }
}

import { ProjectCreationError } from "./errors.js";
import type { CreatedProject, ProjectCreator } from "./ports/project-creator.js";

export type CreateProjectInput = {
  displayName: string;
  parentDirectory: string;
  folderName: string;
};

export type CreateProjectOptions = {
  idGenerator?: () => string;
  clock?: () => string;
};

export class CreateProject {
  private readonly idGenerator: () => string;
  private readonly clock: () => string;

  constructor(private readonly creator: ProjectCreator, options: CreateProjectOptions = {}) {
    this.idGenerator = options.idGenerator ?? (() => globalThis.crypto.randomUUID());
    this.clock = options.clock ?? (() => new Date().toISOString());
  }

  async execute(input: CreateProjectInput): Promise<CreatedProject> {
    if (!input.displayName.trim() || input.displayName.trim().length > 160 || /[\u0000-\u001f]/.test(input.displayName)) {
      throw new ProjectCreationError("INVALID_PROJECT_NAME", "Enter a project name of 1 to 160 characters.");
    }
    if (!input.parentDirectory.trim() || input.parentDirectory.length > 32768) {
      throw new ProjectCreationError("INVALID_PARENT_DIRECTORY", "Choose a valid parent directory.");
    }
    validateFolderName(input.folderName);
    const createdAt = this.clock();
    if (!createdAt.endsWith("Z") || !Number.isFinite(Date.parse(createdAt))) {
      throw new ProjectCreationError("PROJECT_CREATION_FAILED", "The project clock must return a UTC ISO-8601 timestamp.");
    }
    return this.creator.create({
      displayName: input.displayName.trim(),
      parentDirectory: input.parentDirectory,
      folderName: input.folderName,
      projectId: this.idGenerator(),
      createdAt,
    });
  }
}

export function validateFolderName(folderName: string): void {
  const reserved = /^(con|prn|aux|nul|conin\$|conout\$|com[1-9¹²³]|lpt[1-9¹²³])(\..*)?$/i;
  if (!folderName || folderName === "." || folderName === ".." || folderName.length > 240 ||
      /[\\/:*?"<>|\u0000-\u001f]/.test(folderName) || /[. ]$/.test(folderName) || reserved.test(folderName)) {
    throw new ProjectCreationError("INVALID_FOLDER_NAME", "Choose a folder name valid on Windows and without path separators.");
  }
}

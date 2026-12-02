export type CreateProjectCommand = {
  displayName: string;
  parentDirectory: string;
  folderName: string;
  projectId: string;
  createdAt: string;
};

export type CreatedProject = {
  projectRoot: string;
  projectId: string;
  displayName: string;
  createdAt: string;
};

export interface ProjectCreator {
  create(command: CreateProjectCommand): Promise<CreatedProject>;
}

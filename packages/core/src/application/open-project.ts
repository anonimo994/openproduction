import type { ProjectReader } from "./ports/project-reader.js";
import type { ProjectSnapshot } from "../domain/model.js";

export function openProject(reader: ProjectReader): Promise<ProjectSnapshot> {
  return reader.open();
}

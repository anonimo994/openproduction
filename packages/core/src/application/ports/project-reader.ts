import type { ProjectSnapshot } from "../../domain/model.js";

export interface ProjectReader {
  open(): Promise<ProjectSnapshot>;
}

import { lstat, readFile } from "node:fs/promises";
import path from "node:path";
import { projectManifestSchema } from "./sds/schemas.js";

export type DetectedProjectKind = "NATIVE_VERTORIA" | "LEGACY_SDS" | "UNSUPPORTED";

/** Detects supported project roots from the current M2A SDS descriptor, without creating project state. */
export async function detectProjectKind(projectRoot: string): Promise<DetectedProjectKind> {
  const manifestPath = path.join(path.resolve(projectRoot), "project.sds.json");
  try {
    const info = await lstat(manifestPath);
    if (!info.isFile() || info.isSymbolicLink() || ((((info as typeof info & { attributes?: number }).attributes ?? 0) & 0x400) !== 0)) return "UNSUPPORTED";
    const raw = await readFile(manifestPath, "utf8");
    const parsedJson: unknown = JSON.parse(raw);
    const parsed = projectManifestSchema.safeParse(parsedJson);
    if (!parsed.success || parsed.data.schema_version !== "1.0" || parsed.data.project_root_strategy !== "RELATIVE") {
      return "UNSUPPORTED";
    }
    return parsed.data.project_id ? "NATIVE_VERTORIA" : "LEGACY_SDS";
  } catch {
    return "UNSUPPORTED";
  }
}

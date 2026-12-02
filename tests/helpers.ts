import { cp, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const fixtureRoot = fileURLToPath(new URL("./fixtures/sds-v1-minimal/", import.meta.url));

export async function makeFixtureCopy(baseDirectory = os.tmpdir()): Promise<string> {
  const root = await mkdtemp(path.join(baseDirectory, "vertoria-sds-fixture-"));
  await cp(fixtureRoot, root, { recursive: true });
  const manifestPath = path.join(root, "project.sds.json");
  const manifest = JSON.parse(await readFile(manifestPath, "utf8")) as Record<string, unknown>;
  manifest.project_id = randomUUID();
  await writeFile(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, "utf8");
  return root;
}

export async function makeLegacyFixtureCopy(baseDirectory = os.tmpdir()): Promise<string> {
  const root = await mkdtemp(path.join(baseDirectory, "vertoria-legacy-sds-fixture-"));
  await cp(fixtureRoot, root, { recursive: true });
  return root;
}

export async function removeFixtureCopy(root: string): Promise<void> {
  await rm(root, { recursive: true, force: true });
}

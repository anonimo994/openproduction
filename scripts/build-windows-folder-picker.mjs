import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const repositoryRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

export function getWindowsFolderPickerBuildConfig(root = repositoryRoot, windowsDirectory = process.env.WINDIR ?? "C:\\Windows") {
  const frameworkVersion = "v4.0.30319";
  const source = path.join(root, "apps", "server", "windows", "FolderPicker", "Program.cs");
  const output = path.join(root, "dist", "apps", "server", "resources", "vertoria-folder-picker.exe");
  const compilers = [
    path.join(windowsDirectory, "Microsoft.NET", "Framework64", frameworkVersion, "csc.exe"),
    path.join(windowsDirectory, "Microsoft.NET", "Framework", frameworkVersion, "csc.exe"),
  ];
  return { source, output, compilers, args: ["/nologo", "/target:winexe", "/optimize+", "/reference:System.Runtime.Serialization.dll", `/out:${output}`, source] };
}

export async function buildWindowsFolderPicker({ platform = process.platform, root = repositoryRoot, windowsDirectory = process.env.WINDIR ?? "C:\\Windows" } = {}) {
  if (platform !== "win32") return { skipped: true };
  const config = getWindowsFolderPickerBuildConfig(root, windowsDirectory);
  const compiler = config.compilers.find((candidate) => existsSync(candidate));
  if (!compiler) throw new Error("Windows folder-picker build requires the .NET Framework C# compiler (csc.exe); no Visual Studio installation is required.");
  if (!existsSync(config.source)) throw new Error(`Windows folder-picker source is missing: ${path.relative(root, config.source)}`);
  await mkdir(path.dirname(config.output), { recursive: true });
  const result = spawnSync(compiler, config.args, { cwd: root, encoding: "utf8", shell: false, windowsHide: true });
  if (result.error) throw new Error(`Could not launch the .NET Framework compiler: ${result.error.message}`);
  if (result.status !== 0 || !existsSync(config.output)) {
    const diagnostic = [result.stdout, result.stderr].filter(Boolean).join("\n").trim();
    throw new Error(`Windows GUI folder-picker compilation failed.${diagnostic ? `\n${diagnostic}` : ""}`);
  }
  return { skipped: false, output: config.output };
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  try {
    const result = await buildWindowsFolderPicker();
    if (result.skipped) process.stdout.write("[vertoria] Windows folder-picker build skipped on this platform\n");
    else process.stdout.write("[vertoria] Windows folder-picker WinExe compiled\n");
  } catch (error) {
    process.stderr.write(`[vertoria] ${error instanceof Error ? error.message : "Windows folder-picker build failed."}\n`);
    process.exitCode = 1;
  }
}

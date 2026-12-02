import { execFile, type ExecFileOptions } from "node:child_process";
import { stat } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";

export interface LocalDirectoryPicker {
  pickProjectDirectory(): Promise<string | null>;
}

export interface LocalFilePicker {
  pickSourceFile(): Promise<string | null>;
}

export type DirectoryPickerCommand = (file: string, args: string[], options: ExecFileOptions) => Promise<{ stdout: Uint8Array | string }>;

export type DirectoryPickerResponse =
  | { status: "selected"; path: string; ownerStatus?: "valid" | "fallback_null"; ownerHwnd?: string }
  | { status: "cancelled"; ownerStatus?: "valid" | "fallback_null"; ownerHwnd?: string }
  | { status: "error"; code: string; message: string; ownerStatus?: "valid" | "fallback_null"; ownerHwnd?: string };

export class WindowsFolderPickerError extends Error {
  constructor(readonly code: string, message = "Windows folder dialog failed.") {
    super(message);
    this.name = "WindowsFolderPickerError";
  }
}

/** Parses the GUI helper's one-line JSON protocol and preserves selected Unicode paths exactly. */
export function decodeDirectoryPickerOutput(output: Uint8Array): string | null {
  let response: unknown;
  try { response = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(output)); }
  catch { throw new WindowsFolderPickerError("INVALID_HELPER_RESPONSE", "Windows folder dialog returned an invalid result."); }
  if (!response || typeof response !== "object" || !("status" in response)) {
    throw new WindowsFolderPickerError("INVALID_HELPER_RESPONSE", "Windows folder dialog returned an invalid result.");
  }
  const result = response as DirectoryPickerResponse;
  if (result.status === "cancelled") return null;
  if (result.status === "error") throw new WindowsFolderPickerError(result.code || "HELPER_ERROR");
  if (result.status === "selected" && typeof result.path === "string" && path.isAbsolute(result.path)) return result.path;
  throw new WindowsFolderPickerError("INVALID_HELPER_RESPONSE", "Windows folder dialog returned an invalid result.");
}

/** Shared strict UTF-8 boundary for the native supported-source file picker. */
export function decodeSourceFilePickerOutput(output: Uint8Array): string | null {
  const selectedPath = new TextDecoder("utf-8", { fatal: true }).decode(output);
  return selectedPath.length === 0 ? null : selectedPath;
}

const execFileAsync = promisify(execFile);
export const SOURCE_FILE_PICKER_FILTER = "Text / Markdown / Word / PDF (*.txt;*.md;*.markdown;*.docx;*.pdf)|*.txt;*.md;*.markdown;*.docx;*.pdf";
export const WINDOWS_DIRECTORY_PICKER_OPTIONS = {
  windowsHide: true,
  shell: false,
  timeout: 60_000,
  maxBuffer: 4096,
  encoding: "buffer" as const,
};

export function getWindowsDirectoryPickerHelperPath(projectRoot = process.cwd()): string {
  return path.resolve(projectRoot, "dist", "apps", "server", "resources", "vertoria-folder-picker.exe");
}

export async function assertWindowsDirectoryPickerHelperAvailable(projectRoot = process.cwd(), platform: NodeJS.Platform = process.platform): Promise<void> {
  if (platform !== "win32") return;
  const helperPath = getWindowsDirectoryPickerHelperPath(projectRoot);
  try {
    const helper = await stat(helperPath);
    if (!helper.isFile()) throw new Error("not a file");
  } catch {
    throw new WindowsFolderPickerError("HELPER_MISSING", "Windows folder-picker helper is missing or invalid. Run npm run build.");
  }
}

/** Windows-only native folder picker. Launches the compiled GUI helper directly, never a shell. */
export class WindowsDirectoryPicker implements LocalDirectoryPicker {
  constructor(
    private readonly helperPath = getWindowsDirectoryPickerHelperPath(),
    private readonly execute: DirectoryPickerCommand = async (file, args, options) => execFileAsync(file, args, options),
    private readonly platform: NodeJS.Platform = process.platform,
  ) {}

  async pickProjectDirectory(): Promise<string | null> {
    if (this.platform !== "win32") return null;
    const { stdout } = await this.execute(this.helperPath, [], WINDOWS_DIRECTORY_PICKER_OPTIONS);
    return decodeDirectoryPickerOutput(typeof stdout === "string" ? Buffer.from(stdout, "utf8") : stdout);
  }
}

/** Windows native file picker; paths are emitted as UTF-8 and never persisted. */
export class WindowsSourceFilePicker implements LocalFilePicker {
  async pickSourceFile(): Promise<string | null> {
    if (process.platform !== "win32") return null;
    const script = [
      "$utf8 = New-Object -TypeName System.Text.UTF8Encoding -ArgumentList $false",
      "[Console]::OutputEncoding = $utf8",
      "Add-Type -AssemblyName System.Windows.Forms",
      "$dialog = New-Object System.Windows.Forms.OpenFileDialog",
      "$dialog.Title = 'Import a narrative source'",
      `\$dialog.Filter = '${SOURCE_FILE_PICKER_FILTER}'`,
      "$dialog.Multiselect = $false",
      "if ($dialog.ShowDialog() -eq [System.Windows.Forms.DialogResult]::OK) { [Console]::Write($dialog.FileName) }",
      "$dialog.Dispose()",
    ].join("; ");
    const { stdout } = await execFileAsync("powershell.exe", ["-NoProfile", "-STA", "-Command", script], {
      windowsHide: true, timeout: 120_000, maxBuffer: 4096, encoding: "buffer",
    });
    return decodeSourceFilePickerOutput(stdout);
  }
}

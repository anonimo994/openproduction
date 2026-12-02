import { readFile } from "node:fs/promises";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { buildWindowsFolderPicker, getWindowsFolderPickerBuildConfig } from "../scripts/build-windows-folder-picker.mjs";
import { assertWindowsDirectoryPickerHelperAvailable, decodeDirectoryPickerOutput, decodeSourceFilePickerOutput, getWindowsDirectoryPickerHelperPath, SOURCE_FILE_PICKER_FILTER, WindowsDirectoryPicker, WindowsFolderPickerError, WINDOWS_DIRECTORY_PICKER_OPTIONS } from "../apps/server/src/local-directory-picker.js";

const helperSource = new URL("../apps/server/windows/FolderPicker/Program.cs", import.meta.url);

describe("Windows GUI directory-picker helper protocol", () => {
  it.each([
    "C:\\SampleProjects\\Demo",
    "C:\\Producción\\Niños",
    "C:\\José María\\Capítulo 01",
  ])("preserves the selected Unicode path exactly: %s", (selectedPath) => {
    const response = JSON.stringify({ status: "selected", path: selectedPath, ownerStatus: "valid", ownerHwnd: "0x12345" });
    expect(decodeDirectoryPickerOutput(Buffer.from(response, "utf8"))).toBe(selectedPath);
  });

  it("propagates cancellation and helper errors through the structured response", () => {
    expect(decodeDirectoryPickerOutput(Buffer.from('{"status":"cancelled","ownerStatus":"valid"}', "utf8"))).toBeNull();
    expect(() => decodeDirectoryPickerOutput(Buffer.from('{"status":"error","code":"NATIVE_DIALOG_FAILED","message":"safe"}', "utf8")))
      .toThrowError(new WindowsFolderPickerError("NATIVE_DIALOG_FAILED"));
  });

  it("rejects invalid UTF-8, non-JSON, and relative selected paths", () => {
    expect(() => decodeDirectoryPickerOutput(Buffer.from([0x7b, 0xff]))).toThrow("invalid result");
    expect(() => decodeDirectoryPickerOutput(Buffer.from("SELECTED:C:\\folder", "utf8"))).toThrow("invalid result");
    expect(() => decodeDirectoryPickerOutput(Buffer.from('{"status":"selected","path":"relative"}', "utf8"))).toThrow("invalid result");
  });

  it("launches the WinExe directly with shell disabled and hidden process creation", async () => {
    const executable = "C:\\vertoria\\dist\\apps\\server\\resources\\vertoria-folder-picker.exe";
    const executor = vi.fn(async () => ({ stdout: Buffer.from('{"status":"selected","path":"C:\\\\Stories","ownerStatus":"valid"}', "utf8") }));
    const picker = new WindowsDirectoryPicker(executable, executor, "win32");
    await expect(picker.pickProjectDirectory()).resolves.toBe("C:\\Stories");
    expect(executor).toHaveBeenCalledWith(executable, [], expect.objectContaining({ shell: false, windowsHide: true, encoding: "buffer" }));
    expect(WINDOWS_DIRECTORY_PICKER_OPTIONS).not.toHaveProperty("stdio");
  });

  it("returns cancellation from the direct helper invocation", async () => {
    const executor = vi.fn(async () => ({ stdout: Buffer.from('{"status":"cancelled","ownerStatus":"fallback_null"}', "utf8") }));
    await expect(new WindowsDirectoryPicker("folder-picker.exe", executor, "win32").pickProjectDirectory()).resolves.toBeNull();
  });

  it("uses the modern Common Item Dialog and supplies a valid foreground owner HWND", async () => {
    const source = await readFile(helperSource, "utf8");
    expect(source).toContain("interface IFileOpenDialog");
    expect(source).toContain("FosPickFolders = 0x20");
    expect(source).toContain("FosForceFileSystem = 0x40");
    expect(source).toContain("FosPathMustExist = 0x800");
    expect(source).toContain("GetForegroundWindow()");
    expect(source).toContain("NativeMethods.IsWindow(foreground)");
    expect(source).toContain("dialog.Show(owner)");
    expect(source).toContain("ownerStatus = \"fallback_null\"");
    expect(source).not.toContain("dialog.Show(IntPtr.Zero)");
    expect(source).not.toContain("FolderBrowserDialog");
    expect(source).not.toContain("SHBrowseForFolder");
  });

  it("builds as a GUI-subsystem WinExe and skips helper work off Windows", async () => {
    const config = getWindowsFolderPickerBuildConfig("C:\\vertoria", "C:\\Windows");
    expect(config.args).toContain("/target:winexe");
    expect(config.output).toBe(path.join("C:\\vertoria", "dist", "apps", "server", "resources", "vertoria-folder-picker.exe"));
    await expect(buildWindowsFolderPicker({ platform: "linux", root: "/tmp/vertoria" })).resolves.toEqual({ skipped: true });
  });

  it("uses a project-relative helper location and never calls a shell from the directory-picker path", () => {
    expect(getWindowsDirectoryPickerHelperPath("C:\\dev\\vertoria")).toBe(path.join("C:\\dev\\vertoria", "dist", "apps", "server", "resources", "vertoria-folder-picker.exe"));
    expect(WindowsDirectoryPicker.toString()).not.toContain("powershell.exe");
    expect(WindowsDirectoryPicker.toString()).not.toContain("pwsh.exe");
  });

  it("fails clearly at startup when the Windows helper is missing", async () => {
    await expect(assertWindowsDirectoryPickerHelperAvailable("C:\\missing-vertoria-test", "win32"))
      .rejects.toThrow("Run npm run build");
  });
});

describe("Windows native TXT/Markdown picker output decoding", () => {
  it("offers the supported source types in one picker", () => {
    expect(SOURCE_FILE_PICKER_FILTER).toContain("*.txt;*.md;*.markdown;*.docx;*.pdf");
  });
  it.each([
    "C:\\Fuentes\\Capítulo 01.md",
    "C:\\Fuentes\\Niños del Sol.txt",
    "C:\\Fuentes\\José María.md",
    "C:\\Producción\\Niños.docx",
    "C:\\Fuentes\\Capítulo 01.pdf",
  ])("preserves selected Unicode source path exactly: %s", (selectedPath) => {
    expect(decodeSourceFilePickerOutput(Buffer.from(selectedPath, "utf8"))).toBe(selectedPath);
  });

  it("returns null on cancellation and rejects invalid UTF-8", () => {
    expect(decodeSourceFilePickerOutput(Buffer.alloc(0))).toBeNull();
    expect(() => decodeSourceFilePickerOutput(Buffer.from([0x43, 0x3a, 0xff]))).toThrow();
  });
});

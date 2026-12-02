export function getWindowsFolderPickerBuildConfig(root?: string, windowsDirectory?: string): {
  source: string;
  output: string;
  compilers: string[];
  args: string[];
};
export function buildWindowsFolderPicker(options?: { platform?: string; root?: string; windowsDirectory?: string }): Promise<{ skipped: boolean; output?: string }>;

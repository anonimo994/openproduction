export type WorkspaceAspect = "9:16" | "16:9";
export type LayoutPreference = { left: number; middle: number; resultsHeight: number; resultsOpen: boolean };
export type LayoutPreferences = Record<WorkspaceAspect, LayoutPreference>;
export type PanelWidths = { left: number; middle: number; right: number };

export const LAYOUT_STORAGE_KEY = "vertoria.production-v3.layout.v1";
export const DIVIDER_WIDTH = 8;
export const PANEL_MIN = { left: 260, middle: 320, right: 360 };
export const defaultLayouts: LayoutPreferences = {
  "9:16": { left: 0.35, middle: 0.27, resultsHeight: 150, resultsOpen: false },
  "16:9": { left: 0.24, middle: 0.48, resultsHeight: 150, resultsOpen: true },
};

const finite = (value: unknown, fallback: number) => typeof value === "number" && Number.isFinite(value) ? value : fallback;
const clamp = (value: number, low: number, high: number) => Math.min(Math.max(value, low), high);

export function readLayoutPreferences(storage: Pick<Storage, "getItem">): LayoutPreferences {
  try {
    const saved = JSON.parse(storage.getItem(LAYOUT_STORAGE_KEY) ?? "null") as Partial<Record<WorkspaceAspect, Partial<LayoutPreference>>> | null;
    const safe = (aspect: WorkspaceAspect): LayoutPreference => {
      const defaults = defaultLayouts[aspect];
      const value = saved?.[aspect];
      return {
        left: clamp(finite(value?.left, defaults.left), 0, 1),
        middle: clamp(finite(value?.middle, defaults.middle), 0, 1),
        resultsHeight: clamp(finite(value?.resultsHeight, defaults.resultsHeight), 107, 600),
        resultsOpen: typeof value?.resultsOpen === "boolean" ? value.resultsOpen : defaults.resultsOpen,
      };
    };
    return { "9:16": safe("9:16"), "16:9": safe("16:9") };
  } catch {
    return { "9:16": { ...defaultLayouts["9:16"] }, "16:9": { ...defaultLayouts["16:9"] } };
  }
}

export function panelWidths(available: number, preference: LayoutPreference): PanelWidths {
  if (available <= 0) return { left: 0, middle: 0, right: 0 };
  const minimumTotal = PANEL_MIN.left + PANEL_MIN.middle + PANEL_MIN.right;
  if (available < minimumTotal) {
    return { left: available * PANEL_MIN.left / minimumTotal, middle: available * PANEL_MIN.middle / minimumTotal, right: available * PANEL_MIN.right / minimumTotal };
  }
  const left = clamp(available * preference.left, PANEL_MIN.left, available - PANEL_MIN.middle - PANEL_MIN.right);
  const middle = clamp(available * preference.middle, PANEL_MIN.middle, available - left - PANEL_MIN.right);
  return { left, middle, right: available - left - middle };
}

export function moveDivider(widths: PanelWidths, divider: 1 | 2, distance: number): PanelWidths {
  if (divider === 1) {
    const delta = clamp(distance, PANEL_MIN.left - widths.left, widths.middle - PANEL_MIN.middle);
    return { left: widths.left + delta, middle: widths.middle - delta, right: widths.right };
  }
  const delta = clamp(distance, PANEL_MIN.middle - widths.middle, widths.right - PANEL_MIN.right);
  return { left: widths.left, middle: widths.middle + delta, right: widths.right - delta };
}

export function resultHeightLimit(workspaceHeight: number): number {
  return Math.max(107, workspaceHeight - 445);
}

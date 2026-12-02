// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { defaultLayouts, LAYOUT_STORAGE_KEY, moveDivider, PANEL_MIN, panelWidths, readLayoutPreferences, resultHeightLimit } from "./workspace-layout.js";

describe("Production V3.2D layout", () => {
  it("keeps independent presets and clamps both adjacent panels", () => {
    const vertical = panelWidths(1586, defaultLayouts["9:16"]);
    const horizontal = panelWidths(1586, defaultLayouts["16:9"]);
    expect(vertical.left).toBeGreaterThan(horizontal.left);
    expect(horizontal.middle).toBeGreaterThan(vertical.middle);
    const first = moveDivider(vertical, 1, 10000);
    expect(first.middle).toBe(PANEL_MIN.middle);
    expect(first.right).toBe(vertical.right);
    const second = moveDivider(first, 2, 10000);
    expect(second.right).toBe(PANEL_MIN.right);
    expect(second.left).toBe(first.left);
    expect(Object.values(panelWidths(200, defaultLayouts["9:16"])).every(value => value >= 0)).toBe(true);
  });

  it("loads saved values per format and ignores damaged storage", () => {
    const storage = window.localStorage;
    storage.clear();
    expect(readLayoutPreferences(storage)).toEqual(defaultLayouts);
    storage.setItem(LAYOUT_STORAGE_KEY, JSON.stringify({ "9:16": { left: 0.4, middle: 0.25, resultsHeight: 210, resultsOpen: true } }));
    const saved = readLayoutPreferences(storage);
    expect(saved["9:16"].resultsHeight).toBe(210);
    expect(saved["16:9"]).toEqual(defaultLayouts["16:9"]);
    storage.setItem(LAYOUT_STORAGE_KEY, "not json");
    expect(readLayoutPreferences(storage)).toEqual(defaultLayouts);
  });

  it("limits the results height to preserve working panel space", () => {
    expect(resultHeightLimit(818)).toBe(373);
    expect(resultHeightLimit(400)).toBe(107);
  });
});

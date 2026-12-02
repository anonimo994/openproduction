import { describe, expect, it } from "vitest";
import { NormalizeSource } from "../packages/core/src/application/normalize-source.js";

const sourceId = "SRC_12345678123442348234123456789abc";
describe("M2D deterministic narrative normalization", () => {
  it("normalizes BOM and line endings while preserving Unicode, punctuation, and paragraph boundaries", () => {
    const input = "\uFEFFJosé\r\nMaría y los niños.\r\n\r\nLínea 😀 𝄞 final.";
    const result = new NormalizeSource().execute({ sourceId, format: "TXT", text: input });
    expect(result.text).toBe("José\nMaría y los niños.\n\nLínea 😀 𝄞 final.");
    expect(result.structure.blocks).toHaveLength(2);
    expect(result.structure.blocks[0]?.kind).toBe("PARAGRAPH");
    for (const block of result.structure.blocks) expect(result.text.slice(block.startOffset, block.endOffset)).toBe(result.text.slice(block.locator.normalizedStart, block.locator.normalizedEnd));
  });

  it("recognizes only explicit Markdown headings and retains source lines", () => {
    const result = new NormalizeSource().execute({ sourceId, format: "MARKDOWN", text: "# Capítulo uno\n\nCAPÍTULO DOS\ntexto" });
    expect(result.structure.blocks.map(({ kind }) => kind)).toEqual(["HEADING", "PARAGRAPH"]);
    expect(result.structure.blocks[0]?.locator).toMatchObject({ lineStart: 1, headingLevel: 1 });
    expect(result.structure.blocks[1]?.locator).toMatchObject({ lineStart: 3, lineEnd: 4 });
  });

  it("produces stable IDs, checksums, and UTF-16 offsets for astral characters", () => {
    const input = { sourceId, format: "TXT" as const, text: "A😀éñ\n\nFinal" };
    const first = new NormalizeSource().execute(input); const second = new NormalizeSource().execute(input);
    expect(second).toEqual(first);
    expect(first.structure.blocks[0]?.endOffset).toBe("A😀éñ".length);
    expect(first.structure.offsetUnit).toBe("UTF16_CODE_UNITS");
  });

  it("uses PDF page offsets from the extraction sidecar without guessing narrative headings", () => {
    const result = new NormalizeSource().execute({ sourceId, format: "PDF", text: "Uno 😀\nDos", pageLocators: [{ page: 4, startOffset: 0, endOffset: 5 }, { page: 5, startOffset: 6, endOffset: 9 }] });
    expect(result.structure.blocks.map((block) => block.kind)).toEqual(["TEXT_BLOCK", "TEXT_BLOCK"]);
    expect(result.structure.blocks.map((block) => block.locator.pageStart)).toEqual([4, 5]);
  });

  it("maps PDF code-point page offsets across CRLF normalization and astral characters", () => {
    const input = "A😀\r\nB";
    const result = new NormalizeSource().execute({ sourceId, format: "PDF", text: input, pageLocators: [{ page: 1, startOffset: 0, endOffset: 4 }, { page: 2, startOffset: 4, endOffset: 5 }] });
    expect(result.text).toBe("A😀\nB");
    expect(result.structure.blocks.map(({ startOffset, endOffset, locator }) => ({ slice: result.text.slice(startOffset, endOffset), locator }))).toMatchObject([{ slice: "A😀", locator: { pageStart: 1 } }, { slice: "B", locator: { pageStart: 2 } }]);
  });
});

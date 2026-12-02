// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { bindRescueDraftDownload } from "./rescue-draft-controller.js";

afterEach(() => vi.restoreAllMocks());

describe("independent recovery rescue page", () => {
  it("does not read on mount and downloads only after a user click", async () => {
    const button = document.createElement("button");
    const status = document.createElement("p");
    const read = vi.fn().mockResolvedValue({ bytes: new Uint8Array([1, 2, 3]).buffer, suggestedName: "unused.docx", savedAt: 1 });
    const download = vi.fn();
    const now = () => new Date("2026-10-20T18:30:00.000Z");
    const unbind = bindRescueDraftDownload({ button, status, read, download, now });

    expect(read).not.toHaveBeenCalled();
    button.click();
    await vi.waitFor(() => expect(download).toHaveBeenCalledOnce());
    expect(read).toHaveBeenCalledOnce();
    expect(download.mock.calls[0]?.[1]).toMatch(/^rescate-casual-docs-2026-10-20T18-30-00-000Z\.docx$/);
    expect(status.textContent).toContain("no se aplicó a ningún documento");
    unbind();
  });

  it("reports an absent snapshot without downloading", async () => {
    const button = document.createElement("button");
    const status = document.createElement("p");
    const download = vi.fn();
    bindRescueDraftDownload({ button, status, read: vi.fn().mockResolvedValue(null), download });
    button.click();
    await vi.waitFor(() => expect(status.textContent).toContain("No se encontró"));
    expect(download).not.toHaveBeenCalled();
  });
});

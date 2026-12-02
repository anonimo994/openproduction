import { readFile } from "node:fs/promises";
import { describe, expect, it } from "vitest";

const styles = await readFile(new URL("../apps/web/src/styles.css", import.meta.url), "utf8");

describe("launcher layout styles", () => {
  it("keeps the launcher content centered and recent projects in normal page flow", () => {
    expect(styles).toContain(".welcome-panel{z-index:1;align-self:center;width:min(100%,1050px);margin:0 auto;");
    expect(styles).toContain(".recent-projects{max-height:none;overflow:visible}");
    expect(styles).toContain(".recent-expand{display:block;min-height:40px");
  });
});

// @vitest-environment jsdom
import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { renderSafeInlineMarkdown, renderSafeMarkdown } from "./safe-markdown.js";

describe("safe legacy Markdown rendering", () => {
  it("decodes entities and renders basic Markdown as semantic elements", () => {
    render(<article>{renderSafeMarkdown("# Cap&iacute;tulo&nbsp;1\nTexto **importante** &amp; m&aacute;s.")}</article>);
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("Capítulo 1");
    expect(screen.getByText("importante").tagName).toBe("STRONG");
    expect(screen.getByRole("article").textContent).toContain("Texto importante & más.");
  });

  it("keeps raw HTML and unsupported executable tags as inert text", () => {
    const { container } = render(<article>{renderSafeMarkdown("<script>window.attack = true</script>\n<img src=x onerror=alert(1)>")}</article>);
    expect(container.querySelector("script")).toBeNull();
    expect(container.querySelector("img")).toBeNull();
    expect(container.textContent).toContain("<script>window.attack = true</script>");
    expect(container.textContent).toContain("<img src=x onerror=alert(1)>");
  });

  it.each([
    ["&amp;", "&"], ["&quot;", '"'], ["&apos;", "'"], ["&#39;", "'"], ["&#8212;", "—"], ["&nbsp;", " "],
  ])("decodes the textual entity %s without changing surrounding words", (entity, decoded) => {
    const { container } = render(<article>{renderSafeMarkdown(`Antes${entity}después`)}</article>);
    expect(container.querySelector("article")?.textContent).toBe(`Antes${decoded}después`);
  });

  it("preserves paragraph order and line breaks while rendering italic and bold emphasis", () => {
    const { container } = render(<article>{renderSafeMarkdown("Primer **párrafo**\nsegunda línea.\n\n*Después*.")}</article>);
    expect(container.querySelector("article")?.textContent).toBe("Primer párrafosegunda línea.Después.");
    expect(container.querySelectorAll("p")).toHaveLength(2);
    expect(container.querySelector("strong")?.textContent).toBe("párrafo");
    expect(container.querySelector("em")?.textContent).toBe("Después");
    expect(container.querySelectorAll("br")).toHaveLength(1);
  });

  it("formats inline legacy chapter titles without exposing Markdown markers", () => {
    const { container } = render(<h2>{renderSafeInlineMarkdown("**Capítulo 1**&nbsp;")}</h2>);
    expect(container.querySelector("h2")?.textContent).toBe("Capítulo 1 ");
    expect(container.querySelector("strong")?.textContent).toBe("Capítulo 1");
  });
});

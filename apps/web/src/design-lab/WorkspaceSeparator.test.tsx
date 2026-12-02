// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { WorkspaceSeparator } from "./WorkspaceSeparator.js";

afterEach(cleanup);

describe("accessible workspace separators", () => {
  it("moves a vertical separator with keyboard and protects extreme values", () => {
    const move = vi.fn();
    render(<WorkspaceSeparator label="Biblioteca y visor" orientation="vertical" className="pv3-panel-separator" value={400} min={260} max={550} onMove={move}/>);
    const separator = screen.getByRole("separator", { name: "Biblioteca y visor" });
    expect(separator.getAttribute("aria-valuemin")).toBe("260");
    expect(separator.getAttribute("aria-valuemax")).toBe("550");
    fireEvent.keyDown(separator, { key: "ArrowRight" });
    fireEvent.keyDown(separator, { key: "Home" });
    expect(move.mock.calls).toEqual([[16, 400], [-140, 400]]);
  });

  it("supports a horizontal result divider and restores text selection after drag", () => {
    const move = vi.fn();
    render(<WorkspaceSeparator label="Altura de resultados" orientation="horizontal" className="pv3-results-separator" value={150} min={107} max={400} onMove={move}/>);
    const separator = screen.getByRole("separator", { name: "Altura de resultados" });
    fireEvent.keyDown(separator, { key: "ArrowUp" });
    expect(move).toHaveBeenCalledWith(16, 150);
    fireEvent.pointerDown(separator, { button: 0, pointerId: 1, clientY: 200 });
    expect(document.body.style.userSelect).toBe("none");
    fireEvent.pointerMove(separator, { pointerId: 1, clientY: 180 });
    fireEvent.pointerUp(separator, { pointerId: 1 });
    expect(move).toHaveBeenCalledWith(20, 150);
    expect(document.body.style.userSelect).toBe("");
  });
});

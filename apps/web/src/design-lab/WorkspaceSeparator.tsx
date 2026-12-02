import { useRef, useState, type PointerEvent, type KeyboardEvent } from "react";

type Props = {
  label: string;
  orientation: "vertical" | "horizontal";
  value: number;
  min: number;
  max: number;
  className: string;
  onMove: (distance: number, startingValue: number) => void;
};

export function WorkspaceSeparator({ label, orientation, value, min, max, className, onMove }: Props) {
  const drag = useRef<{ coordinate: number; value: number; previousSelection: string } | null>(null);
  const [active, setActive] = useState(false);
  const coordinate = (event: PointerEvent<HTMLElement>) => orientation === "vertical" ? event.clientX : event.clientY;
  const stop = (event: PointerEvent<HTMLElement>) => {
    if (!drag.current) return;
    document.body.style.userSelect = drag.current.previousSelection;
    drag.current = null;
    setActive(false);
    if (event.currentTarget.hasPointerCapture?.(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
  };
  const onKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    const reverse = orientation === "horizontal";
    const step = event.shiftKey ? 32 : 16;
    const delta = event.key === "Home" ? min - value : event.key === "End" ? max - value
      : event.key === "ArrowLeft" || event.key === "ArrowUp" ? (reverse ? step : -step)
      : event.key === "ArrowRight" || event.key === "ArrowDown" ? (reverse ? -step : step) : null;
    if (delta === null) return;
    event.preventDefault();
    onMove(delta, value);
  };
  return <div className={`${className}${active ? " is-dragging" : ""}`} role="separator" tabIndex={0}
    aria-label={label} aria-orientation={orientation} aria-valuemin={Math.round(min)} aria-valuemax={Math.round(max)} aria-valuenow={Math.round(value)}
    onKeyDown={onKeyDown}
    onPointerDown={event => {
      if (event.button !== 0) return;
      event.preventDefault();
      drag.current = { coordinate: coordinate(event), value, previousSelection: document.body.style.userSelect };
      document.body.style.userSelect = "none";
      event.currentTarget.setPointerCapture?.(event.pointerId);
      setActive(true);
    }}
    onPointerMove={event => { if (drag.current) onMove((coordinate(event) - drag.current.coordinate) * (orientation === "horizontal" ? -1 : 1), drag.current.value); }}
    onPointerUp={stop} onPointerCancel={stop} onLostPointerCapture={event => { if (drag.current) stop(event); }} />;
}

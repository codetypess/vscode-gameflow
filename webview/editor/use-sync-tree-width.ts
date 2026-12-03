import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type KeyboardEvent, type PointerEvent } from "react";

const storageKey = "gameflow.pagePsdSync.treeWidth";
const minimum = 190, limit = 520;
const clamp = (value: number, maximum: number) => Math.max(minimum, Math.min(maximum, value));

function readWidth() {
  try {
    const value = Number(localStorage.getItem(storageKey));
    if (Number.isFinite(value) && value >= minimum && value <= limit) return value;
  } catch { /* Use the default column width when local storage is unavailable. */ }
  return null;
}

export function useSyncTreeWidth() {
  const layoutRef = useRef<HTMLDivElement>(null);
  const [preferred, setPreferred] = useState(readWidth);
  const [available, setAvailable] = useState(0);
  const gesture = useRef<{ pointerId: number; x: number; width: number } | null>(null);
  const latest = useRef(preferred);
  const details = Math.min(300, Math.max(220, available * .23));
  const maximum = Math.max(minimum, Math.min(limit, available - details - 480));
  const width = clamp(preferred ?? Math.min(270, available * .21), maximum);

  useLayoutEffect(() => {
    const layout = layoutRef.current!;
    setAvailable(layout.getBoundingClientRect().width);
    const observer = new ResizeObserver(([entry]) => setAvailable(entry.contentRect.width));
    observer.observe(layout);
    return () => observer.disconnect();
  }, []);

  const save = () => {
    if (latest.current === null) return;
    try { localStorage.setItem(storageKey, String(latest.current)); }
    catch { /* Keep the width for the current dialog when storage is unavailable. */ }
  };
  useEffect(() => save, []);
  const update = (next: number) => {
    latest.current = clamp(Math.round(next), maximum);
    setPreferred(latest.current);
  };
  const move = (event: PointerEvent<HTMLElement>) => {
    const start = gesture.current;
    if (!start || start.pointerId !== event.pointerId) return;
    event.preventDefault(); event.stopPropagation();
    update(start.width + event.clientX - start.x);
  };
  const finish = (event: PointerEvent<HTMLElement>, finalPosition: boolean) => {
    if (!gesture.current || gesture.current.pointerId !== event.pointerId) return;
    if (finalPosition) move(event);
    gesture.current = null;
    save();
    if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
  };

  return {
    layoutRef,
    style: { "--sync-tree-width": `${width}px` } as CSSProperties,
    dividerProps: {
      role: "separator",
      "aria-label": "调整节点树宽度",
      "aria-orientation": "vertical" as const,
      "aria-valuenow": width,
      "aria-valuemin": minimum,
      "aria-valuemax": maximum,
      tabIndex: 0,
      onPointerDown: (event: PointerEvent<HTMLDivElement>) => {
        if (event.button !== 0 || !event.isPrimary || gesture.current || available <= 900) return;
        event.preventDefault(); event.stopPropagation();
        gesture.current = { pointerId: event.pointerId, x: event.clientX, width };
        event.currentTarget.setPointerCapture(event.pointerId);
      },
      onPointerMove: move,
      onPointerUp: (event: PointerEvent<HTMLDivElement>) => finish(event, true),
      onPointerCancel: (event: PointerEvent<HTMLDivElement>) => finish(event, false),
      onLostPointerCapture: (event: PointerEvent<HTMLDivElement>) => finish(event, false),
      onKeyDown: (event: KeyboardEvent<HTMLDivElement>) => {
        const next = event.key === "ArrowLeft" ? width - 8 : event.key === "ArrowRight" ? width + 8
          : event.key === "Home" ? minimum : event.key === "End" ? maximum : undefined;
        if (next === undefined) return;
        event.preventDefault(); event.stopPropagation();
        update(next); save();
      },
    },
  };
}

import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";

interface DialogSize {
  width: number;
  height: number;
}

interface Options {
  storageKey: string;
  defaultWidth: number;
  defaultHeight: number;
  minWidth: number;
  minHeight: number;
  viewportMargin?: number;
}

interface ResizeGesture extends DialogSize {
  pointerId: number;
  x: number;
  y: number;
  edge: SyncDialogResizeEdge;
}

export const syncDialogResizeEdges = ["n", "e", "s", "w", "ne", "se", "sw", "nw"] as const;
export type SyncDialogResizeEdge = typeof syncDialogResizeEdges[number];

function readSize({ storageKey, defaultWidth, defaultHeight, minWidth, minHeight }: Options): DialogSize {
  try {
    const saved = JSON.parse(localStorage.getItem(storageKey) ?? "null");
    const width = Number(saved?.width ?? saved?.w);
    const height = Number(saved?.height ?? saved?.h);
    if (Number.isFinite(width) && width > 0 && Number.isFinite(height) && height > 0) return { width: Math.max(minWidth, width), height: Math.max(minHeight, height) };
  } catch { /* Use the default size when Webview storage is unavailable. */ }
  return { width: defaultWidth, height: defaultHeight };
}

function fitViewport(size: DialogSize, options: Options): DialogSize {
  const margin = options.viewportMargin ?? 16;
  const maxWidth = Math.max(1, innerWidth - margin);
  const maxHeight = Math.max(1, innerHeight - margin);
  return {
    width: Math.min(maxWidth, Math.max(options.minWidth, size.width)),
    height: Math.min(maxHeight, Math.max(options.minHeight, size.height)),
  };
}

export function useSyncDialogSize(options: Options) {
  const preferred = useRef<DialogSize | null>(null);
  if (!preferred.current) preferred.current = readSize(options);
  const [size, setSize] = useState<DialogSize>(() => fitViewport(preferred.current!, options));
  const latest = useRef(preferred.current);
  const gesture = useRef<ResizeGesture | null>(null);

  const save = () => {
    try { localStorage.setItem(options.storageKey, JSON.stringify(latest.current)); }
    catch { /* Keep the size for this session when Webview storage is unavailable. */ }
  };
  const resize = (event: ReactPointerEvent<HTMLElement>) => {
    const start = gesture.current;
    if (!start || start.pointerId !== event.pointerId) return;
    const deltaX = 2 * (event.clientX - start.x);
    const deltaY = 2 * (event.clientY - start.y);
    const width = start.edge.includes("e") ? start.width + deltaX : start.edge.includes("w") ? start.width - deltaX : start.width;
    const height = start.edge.includes("s") ? start.height + deltaY : start.edge.includes("n") ? start.height - deltaY : start.height;
    const next = fitViewport({ width, height }, options);
    latest.current = next;
    setSize(next);
  };
  const finish = (event: ReactPointerEvent<HTMLElement>, applyFinalPosition: boolean) => {
    if (!gesture.current || gesture.current.pointerId !== event.pointerId) return;
    if (applyFinalPosition) resize(event);
    gesture.current = null;
    save();
    if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
  };

  useEffect(() => save, []);
  useEffect(() => {
    const resizeViewport = () => setSize(fitViewport(latest.current, options));
    window.addEventListener("resize", resizeViewport);
    return () => window.removeEventListener("resize", resizeViewport);
  }, [options.minWidth, options.minHeight, options.viewportMargin]);

  return {
    size,
    resizeEdgeProps: (edge: SyncDialogResizeEdge) => ({
      onPointerDown: (event: ReactPointerEvent<HTMLElement>) => {
        event.preventDefault();
        const bounds = event.currentTarget.closest('dialog, [role="dialog"]')?.getBoundingClientRect();
        gesture.current = {
          pointerId: event.pointerId,
          x: event.clientX,
          y: event.clientY,
          edge,
          width: bounds?.width ?? latest.current.width,
          height: bounds?.height ?? latest.current.height,
        };
        event.currentTarget.setPointerCapture(event.pointerId);
      },
      onPointerMove: resize,
      onPointerUp: (event: ReactPointerEvent<HTMLElement>) => finish(event, true),
      onPointerCancel: (event: ReactPointerEvent<HTMLElement>) => finish(event, false),
      onLostPointerCapture: (event: ReactPointerEvent<HTMLElement>) => finish(event, false),
    }),
  };
}

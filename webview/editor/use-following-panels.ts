import { useCallback, useLayoutEffect, useRef, useState, type RefObject } from "react";
import { placeCanvasPanels, type PanelPreferences } from "../lib/canvas-panels";

import { panelMinimum } from "../../shared/panel-width";

export const PROTOTYPE_PANELS = { leftWidth: panelMinimum.prototype, rightWidth: panelMinimum.prototype, footer: 0, minFollowHeight: 400 };

export function useFollowingPanels(viewport: RefObject<HTMLDivElement>, active: boolean, content: { x: number; y: number; width: number } | null, showTree: boolean, showInspector: boolean, preferences: PanelPreferences, topInset = 0) {
  const elements = useRef<{ left: HTMLElement | null; right: HTMLElement | null }>({ left: null, right: null });
  const leftRef = useCallback((el: HTMLElement | null) => { elements.current.left = el; }, []);
  const rightRef = useCallback((el: HTMLElement | null) => { elements.current.right = el; }, []);
  const [measurement, setMeasurement] = useState({ width: 0, height: 0 });
  useLayoutEffect(() => {
    const element = viewport.current;
    if (!active || !element) return;
    const controls = [...element.querySelectorAll<HTMLElement>(".canvas-toolbar")];
    const measure = () => {
      const width = element.clientWidth, fullHeight = element.clientHeight;
      if (!width || !fullHeight) return;
      const originY = element.getBoundingClientRect().top;
      // Only the bottom toolbar limits panel height; top controls use topInset.
      const height = Math.max(0, Math.min(fullHeight, ...controls.filter(control => control.offsetHeight > 0).map(control => control.getBoundingClientRect().top - originY)));
      setMeasurement(old => old.width === width && old.height === height ? old : { width, height });
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    controls.forEach(control => observer.observe(control));
    return () => observer.disconnect();
  }, [active, viewport, !!content]);
  const available = { ...measurement, height: Math.max(0, measurement.height - topInset) };
  // With minFollowHeight, the available space determines the top and max height of both panels.
  const positionsAt = (dx: number, dy: number) => placeCanvasPanels(available, content ? { ...content, x: content.x + dx, y: content.y + dy - topInset } : { x: 0, y: 0, width: 0 }, { left: 0, right: 0 }, {
    ...PROTOTYPE_PANELS, ...preferences, leftWidth: showTree ? PROTOTYPE_PANELS.leftWidth : 0, rightWidth: showInspector ? PROTOTYPE_PANELS.rightWidth : 0
  });
  const positions = positionsAt(0, 0);
  const paint = (dx: number, dy: number) => {
    const next = positionsAt(dx, dy);
    for (const side of ["left", "right"] as const) {
      const el = elements.current[side];
      if (!el) continue;
      el.style.left = `${next[side].left}px`;
      el.style.top = `${next[side].top + topInset}px`;
      el.style.maxHeight = `${next[side].maxHeight}px`;
      el.style.width = `${next[side].width}px`;
    }
  };
  const painter = useRef(paint);
  const offset = useRef({ x: 0, y: 0 });
  useLayoutEffect(() => {
    painter.current = paint;
    if (offset.current.x || offset.current.y) paint(offset.current.x, offset.current.y);
  });
  const moveBy = useCallback((x: number, y: number) => {
    offset.current = { x, y };
    painter.current(x, y);
  }, []);
  const visibility = measurement.width && content ? "visible" as const : "hidden" as const;
  return { positions, moveBy, leftRef, rightRef, leftStyle: { ...positions.left, top: positions.left.top + topInset, right: "auto", visibility }, rightStyle: { ...positions.right, top: positions.right.top + topInset, right: "auto", visibility } };
}

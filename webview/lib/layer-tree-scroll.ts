import { useLayoutEffect, useState, type RefObject } from "react";

export function useStickyLayerLevels(viewportRef: RefObject<HTMLDivElement>, enabled = true) {
  const [levels, setLevels] = useState(0);
  useLayoutEffect(() => {
    const viewport = viewportRef.current;
    if (!enabled || !viewport) return;
    const measure = () => {
      const height = viewport.querySelector('[role="treeitem"]')?.getBoundingClientRect().height ?? 0;
      setLevels(height ? Math.min(3, Math.floor(viewport.clientHeight / (2 * height))) : 0);
    };
    const observer = new ResizeObserver(measure);
    observer.observe(viewport);
    // The content can resize independently of the viewport after fonts or branches change.
    if (viewport.firstElementChild) observer.observe(viewport.firstElementChild);
    measure();
    return () => observer.disconnect();
  }, [viewportRef, enabled]);
  return enabled ? levels : 0;
}

export function revealLayerRow(row: HTMLElement) {
  const viewport = row.closest<HTMLDivElement>(".ui-scroll-area-viewport");
  if (!viewport) return;
  const viewportTop = viewport.getBoundingClientRect().top + viewport.clientTop;
  const viewportBottom = viewportTop + viewport.clientHeight;
  const bounds = row.getBoundingClientRect();
  let visibleTop = viewportTop;
  let ancestorHeight = 0;
  // A sticky row stays inside its branch, so only this row's own ancestors can cover it.
  for (let branch = row.parentElement?.parentElement?.closest(".layer-branch"); branch; branch = branch.parentElement?.closest(".layer-branch")) {
    const parentRow = branch.firstElementChild;
    if (!parentRow?.classList.contains("layer-sticky")) continue;
    const parentBounds = parentRow.getBoundingClientRect();
    visibleTop = Math.max(visibleTop, parentBounds.bottom);
    ancestorHeight += parentBounds.height;
  }
  if (bounds.top < visibleTop - 0.5 && row.parentElement) {
    viewport.scrollTop += row.parentElement.getBoundingClientRect().top - viewportTop - ancestorHeight;
  } else if (bounds.bottom > viewportBottom + 0.5) {
    viewport.scrollTop += bounds.bottom - viewportBottom;
  }
}

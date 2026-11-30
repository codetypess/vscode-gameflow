import { canvasDotGrid, type GridCamera } from "../lib/canvas-grid";

/** Temporary display offsets. The document and camera are committed on pointerup. */
export function beginCanvasDragPreview(viewport: HTMLElement, camera: GridCamera, pageId: string | undefined, movePanels: (x: number, y: number) => void) {
  const movingPage = pageId !== undefined;
  const selector = movingPage ? `:scope > .canvas-world > [data-page-id="${CSS.escape(pageId)}"]`
    : ":scope > .canvas-world, :scope > .selection-box, :scope > .selection-anchor";
  const targets = viewport.querySelectorAll<HTMLElement>(selector);
  const dots = movingPage ? null : viewport.querySelector<HTMLElement>(":scope > .canvas-dots");
  const originalGrid = dots?.style.backgroundPosition;
  viewport.dataset.dragPreview = movingPage ? "page" : "pan";
  let frame: number | undefined;
  let dx = 0, dy = 0;
  function paint() {
    frame = undefined;
    for (const target of targets) target.style.translate = `${dx}px ${dy}px`;
    if (dots) {
      const grid = canvasDotGrid({ ...camera, x: camera.x + dx, y: camera.y + dy });
      dots.style.backgroundPosition = `${grid.x}px ${grid.y}px`;
    }
    const scale = movingPage ? camera.zoom : 1;
    movePanels(dx * scale, dy * scale);
  }
  return {
    move(x: number, y: number) {
      dx = x; dy = y;
      if (frame === undefined) frame = requestAnimationFrame(paint);
    },
    clear() {
      if (frame !== undefined) cancelAnimationFrame(frame);
      for (const target of targets) target.style.removeProperty("translate");
      if (dots) dots.style.backgroundPosition = originalGrid ?? "";
      movePanels(0, 0);
      delete viewport.dataset.dragPreview;
    }
  };
}

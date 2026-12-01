import { useEffect, useRef } from "react";

const dialogSelector = 'dialog.workbench-dialog, .workbench-dialog[role="dialog"]';
const interactiveSelector = 'button, input, select, textarea, label, a[href], [contenteditable], [tabindex], [role="button"]';
const grabWidth = 96;

interface Point { x: number; y: number }

interface Drag {
  pointerId: number;
  pointer: Point;
  title: Point;
  offset: Point;
}

export function useDialogDrag(enabled: boolean) {
  const heading = useRef<HTMLElement>(null);

  useEffect(() => {
    const title = heading.current;
    const dialog = title?.closest<HTMLElement>(dialogSelector);
    if (!enabled || !title || !dialog) return;

    const listeners = new AbortController();
    const options = { signal: listeners.signal };
    const initialTranslate = dialog.style.translate;
    let offset = { x: 0, y: 0 };
    let drag: Drag | undefined;

    const placeTitle = (rect: DOMRect, x: number, y: number) => {
      const visibleWidth = Math.min(grabWidth, rect.width, window.innerWidth);
      const left = Math.min(window.innerWidth - visibleWidth, Math.max(visibleWidth - rect.width, x));
      const top = Math.min(Math.max(0, window.innerHeight - rect.height), Math.max(0, y));
      offset = { x: offset.x + left - rect.left, y: offset.y + top - rect.top };
      // Keep the dialog's centering, Radix positioning, and resize logic in place.
      dialog.style.translate = offset.x || offset.y ? `${offset.x}px ${offset.y}px` : initialTranslate;
    };

    const keepTitleVisible = () => {
      if (!offset.x && !offset.y) return;
      const rect = title.getBoundingClientRect();
      if (rect.width && rect.height) placeTitle(rect, rect.left, rect.top);
    };

    const move = (event: PointerEvent) => {
      if (!drag || drag.pointerId !== event.pointerId) return;
      placeTitle(title.getBoundingClientRect(), drag.title.x + event.clientX - drag.pointer.x, drag.title.y + event.clientY - drag.pointer.y);
    };

    const finish = (cancel: boolean) => {
      if (!drag) return;
      const { pointerId, offset: startOffset } = drag;
      drag = undefined;
      if (title.hasPointerCapture(pointerId)) title.releasePointerCapture(pointerId);
      if (cancel) {
        const rect = title.getBoundingClientRect();
        placeTitle(rect, rect.left + startOffset.x - offset.x, rect.top + startOffset.y - offset.y);
      }
    };

    title.addEventListener("pointerdown", event => {
      if (!event.isPrimary || event.button !== 0 || drag) return;
      const control = (event.target as Element).closest(interactiveSelector);
      if (title.contains(control)) return;
      const rect = title.getBoundingClientRect();
      drag = { pointerId: event.pointerId, pointer: { x: event.clientX, y: event.clientY }, title: { x: rect.left, y: rect.top }, offset };
      event.preventDefault();
      title.setPointerCapture(event.pointerId);
    }, options);
    title.addEventListener("pointermove", move, options);
    title.addEventListener("pointerup", event => {
      if (drag?.pointerId !== event.pointerId) return;
      move(event);
      finish(false);
    }, options);
    const cancelPointer = (event: PointerEvent) => {
      if (drag?.pointerId === event.pointerId) finish(true);
    };
    title.addEventListener("pointercancel", cancelPointer, options);
    title.addEventListener("lostpointercapture", cancelPointer, options);
    window.addEventListener("blur", () => finish(true), options);
    window.addEventListener("resize", keepTitleVisible, options);

    const observer = new ResizeObserver(keepTitleVisible);
    observer.observe(dialog);
    return () => {
      listeners.abort();
      observer.disconnect();
      finish(false);
      dialog.style.translate = initialTranslate;
    };
  }, [enabled]);

  return heading;
}

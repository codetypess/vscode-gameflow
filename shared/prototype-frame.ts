import type { Frame, GameFlowPage, PrototypeFrame } from "./model";
import { AXES, constrainedPosition, constraintOffset } from "./ui-layout";
import { DEFAULT_DESIGN_SIZE, type DesignSize } from "./workbench-settings";

export function prototypeFrame(page: GameFlowPage, designSize: DesignSize): Frame | undefined {
  if (page.rootType === "UIBox") return undefined;
  const { width, height } = page.prototype?.designSize ?? designSize;
  return {
    x: page.prototype?.x ?? page.frame.x - Math.round((width - page.frame.width) / 2),
    y: page.prototype?.y ?? page.frame.y - Math.round((height - page.frame.height) / 2),
    width, height
  };
}

export function pageInPrototype(page: GameFlowPage, outer: Frame): Frame {
  const frame = { ...page.frame };
  if (!page.prototype) { frame.x -= outer.x; frame.y -= outer.y; }
  for (const axis of ["x", "y"] as const) {
    const { size, leading, trailing } = AXES[axis];
    const available = outer[size];
    if (page.layout?.[leading] != null && page.layout[trailing] != null) {
      const length = available - constraintOffset(page.layout, leading, available) - constraintOffset(page.layout, trailing, available);
      if (Number.isFinite(length)) frame[size] = Math.max(1, length);
    }
    const position = constrainedPosition(page.layout, axis, available, frame[size]);
    if (position !== undefined && Number.isFinite(position)) frame[axis] = position;
  }
  return frame;
}

export function previewPage(page: GameFlowPage, designSize: DesignSize): GameFlowPage {
  const outer = prototypeFrame(page, designSize);
  if (!outer) return page;
  const { width, height } = pageInPrototype(page, outer);
  return page.frame.width === width && page.frame.height === height ? page : { ...page, frame: { ...page.frame, width, height } };
}

export function pageCanvasBounds(page: GameFlowPage, designSize: DesignSize, editing = false): Frame {
  const outer = prototypeFrame(page, designSize);
  if (!outer) return editing ? { ...page.frame, x: 0, y: 0 } : page.frame;
  const inner = pageInPrototype(page, outer);
  const left = Math.min(0, inner.x), top = Math.min(0, inner.y);
  return {
    x: left + (editing ? -inner.x : outer.x), y: top + (editing ? -inner.y : outer.y),
    width: Math.max(outer.width, inner.x + inner.width) - left,
    height: Math.max(outer.height, inner.y + inner.height) - top
  };
}

export function configurePrototype(page: GameFlowPage, outer: Frame, patch: Partial<PrototypeFrame>): GameFlowPage {
  const { x, y } = outer;
  return {
    ...page, prototype: { x, y, ...page.prototype, ...patch },
    frame: page.prototype ? page.frame : { ...page.frame, x: page.frame.x - x, y: page.frame.y - y }
  };
}

export function movePageOnCanvas(page: GameFlowPage, x: number, y: number, designSize: DesignSize): GameFlowPage {
  if (page.prototype && page.rootType !== "UIBox") return { ...page, prototype: { ...page.prototype, x, y } };
  const original = prototypeFrame(page, designSize) ?? page.frame;
  return { ...page, frame: { ...page.frame, x: page.frame.x + (x - original.x), y: page.frame.y + (y - original.y) } };
}

export function duplicatePagePosition(page: GameFlowPage, designSize: DesignSize = DEFAULT_DESIGN_SIZE): GameFlowPage {
  const origin = prototypeFrame(page, designSize) ?? page.frame;
  return movePageOnCanvas(page, origin.x + pageCanvasBounds(page, designSize).width + 80, origin.y, designSize);
}

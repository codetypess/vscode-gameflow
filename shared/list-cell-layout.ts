import type { Frame, GameFlowNode, GameFlowPage } from "./model";

export function listScrollType(list: GameFlowNode) {
  return list.layout?.scrollType ?? (list.layout?.direction === "vertical" ? 1 : 2);
}

/** The IDE repeats complete lines while the start of the line lies inside the content viewport. */
export function listCellPositions(list: GameFlowNode, bounds: Frame, template: GameFlowPage) {
  const layout = list.layout ?? {};
  const left = layout.paddingLeft ?? 0, top = layout.paddingTop ?? 0;
  const width = bounds.width - left - (layout.paddingRight ?? 0);
  const height = bounds.height - top - (layout.paddingBottom ?? 0);
  const horizontal = listScrollType(list) === 1;
  const dx = template.frame.width + (layout.gapX ?? 0), dy = template.frame.height + (layout.gapY ?? 0);
  if (template.frame.width <= 0 || template.frame.height <= 0 || !Number.isFinite(dx) || !Number.isFinite(dy) || dx <= 0 || dy <= 0) throw new Error("列表项尺寸和含间距的步长必须为正数。");
  const lines = width > 0 && height > 0 ? Math.ceil(horizontal ? width / dx : height / dy) : 0;
  const wrap = layout.wrapCount ?? 1;
  return { left, top, width, height, columns: horizontal ? lines : wrap, rows: horizontal ? wrap : lines, dx, dy, horizontal };
}

export function listCellOffset(grid: ReturnType<typeof listCellPositions>, index: number) {
  const column = grid.horizontal ? Math.floor(index / grid.rows) : index % grid.columns;
  const row = grid.horizontal ? index % grid.rows : Math.floor(index / grid.columns);
  return { x: column * grid.dx, y: row * grid.dy };
}

import type { Frame, GameFlowNode, GameFlowPage } from "./model";
import { nodeImageSlot, builtinPath, builtinImage, progressRatio } from "./image-slots";
import { canHaveChildren, flowType } from "./ui-components";
import { listScrollType } from "./list-cell-layout";
import type { Constraint, ConstraintLayout } from "./ui-config";
import { layoutLabel } from "./label-text";
import { sliderOwner } from "./ui-parts";
import { axisAnchor, axisScale, framePolygon, IDENTITY, intersectPolygons, inverse, multiply, nodeMatrix, polygonBounds, translation, type Matrix, type Point } from "./ui-transform";

export type SizeSource = "explicit" | "measured" | "stretch";
export type ResourceSizes = ReadonlyMap<string, { width: number; height: number }>;
export interface ResolvedNode { local: Frame; absolute: Frame; matrix: Matrix; parentMatrix: Matrix; inverse: Matrix | null; corners: Point[]; clipPolygon?: Point[]; widthSource: SizeSource; heightSource: SizeSource; clip?: Frame }
export interface LayoutResult { nodes: Map<string, ResolvedNode>; issues: { nodeId: string; message: string }[] }
export const AXES = {
  x: { size: "width", mode: "widthMode", leading: "left", trailing: "right", center: "centerX", padStart: "paddingLeft", padEnd: "paddingRight", scroll: "scrollX", positionOffset: "positionOffsetX" },
  y: { size: "height", mode: "heightMode", leading: "top", trailing: "bottom", center: "centerY", padStart: "paddingTop", padEnd: "paddingBottom", scroll: "scrollY", positionOffset: "positionOffsetY" }
} as const;
export type Axis = keyof typeof AXES;
export function constraintsFor(axis: Axis): Constraint[] { const a = AXES[axis]; return [a.leading, a.trailing, a.center]; }
export function constraintOffset(layout: ConstraintLayout | undefined, key: Constraint, available: number) {
  return (layout?.[key] ?? 0) * (layout?.layoutUnit === "percent" ? available / 100 : 1);
}
export function constrainedPosition(layout: ConstraintLayout | undefined, axis: Axis, available: number, length: number, start = 0, pivot = 0) {
  const { center, leading, trailing } = AXES[axis];
  if (layout?.[center] != null) return Math.round(start + (available - length) / 2 + constraintOffset(layout, center, available) + pivot);
  if (layout?.[leading] != null) return Math.round(start + constraintOffset(layout, leading, available) + pivot);
  if (layout?.[trailing] != null) return Math.round(start + available - length - constraintOffset(layout, trailing, available) + pivot);
}
export function managedAxis(parent: GameFlowNode | undefined, axis: Axis): boolean {
  const flow = flowType(parent); return flow === "grid" || flow === (axis === "x" ? "hbox" : "vbox");
}
export function intersectFrames(a: Frame, b: Frame): Frame {
  const x = Math.max(a.x, b.x), y = Math.max(a.y, b.y);
  return { x, y, width: Math.max(0, Math.min(a.x + a.width, b.x + b.width) - x), height: Math.max(0, Math.min(a.y + a.height, b.y + b.height) - y) };
}

/** Resolve layout in parent space, then compose affine geometry without DOM measurements. */
export function resolvePageLayout(page: GameFlowPage, resourceSizes?: ResourceSizes): LayoutResult {
  const result: LayoutResult = { nodes: new Map(), issues: [] };
  const byId = new Map(page.nodes.map((n) => [n.id, n]));
  const children = new Map<string | undefined, GameFlowNode[]>();
  for (const n of page.nodes) { const list = children.get(n.parentId) ?? []; list.push(n); children.set(n.parentId, list); }
  const sizes = new Map<string, { value: number; source: SizeSource }>();
  const computing = new Set<string>();
  const fail = (message: string): never => { throw new Error(message); };
  const has = (n: GameFlowNode, axis: Axis) => constraintsFor(axis).some((key) => n.layout?.[key] != null);
  const pad = (n: GameFlowNode, axis: Axis) => [n.layout?.[AXES[axis].padStart] ?? 0, n.layout?.[AXES[axis].padEnd] ?? 0];
  const source = (n: GameFlowNode, axis: Axis): SizeSource => {
    const a = AXES[axis], l = n.layout;
    if (l?.[a.leading] != null && l?.[a.trailing] != null) return "stretch";
    return l?.[a.mode] === "measured" || (n.type === "image" && n.widget?.useSourceSize) ? "measured" : "explicit";
  };
  const content = (parent: GameFlowNode | undefined, axis: Axis): { start: number; size: number } => {
    if (!parent) return { start: 0, size: page.frame[AXES[axis].size] };
    const [start, end] = pad(parent, axis), available = size(parent, axis).value - start - end;
    if (available < 0) fail(`${parent.name}：内边距超过容器尺寸`);
    return { start, size: available };
  };
  const size = (n: GameFlowNode, axis: Axis): { value: number; source: SizeSource } => {
    const key = `${n.id}:${axis}`, saved = sizes.get(key); if (saved) return saved;
    if (computing.has(key)) fail(`${n.name}：内容尺寸与子节点约束形成循环依赖`);
    computing.add(key);
    try {
      const a = AXES[axis], s = source(n, axis), l = n.layout;
      let value = n.frame[a.size];
      const parent = byId.get(n.parentId ?? "");
      if (managedAxis(parent, axis) && has(n, axis)) fail(`${n.name}：父容器排布管理${axis === "x" ? "水平" : "垂直"}轴，请清除该轴约束`);
      if (s === "stretch") {
        const p = content(parent, axis);
        value = (p.size - constraintOffset(l, a.leading, p.size) - constraintOffset(l, a.trailing, p.size)) / (axisScale(n.transform, axis) || .01);
      } else if (s === "measured") {
        const items = children.get(n.id) ?? [], flow = flowType(n), [start, end] = pad(n, axis);
        if (canHaveChildren(n)) {
          const main = flow === (axis === "x" ? "hbox" : "vbox");
          const cross = flow === (axis === "x" ? "vbox" : "hbox");
          for (const child of items) {
            const cl = child.layout;
            if ((flow !== "free" && has(child, axis)) || cl?.[a.trailing] != null || cl?.[a.center] != null || (cl?.layoutUnit === "percent" && cl?.[a.leading] != null)) {
              fail(`${n.name}：内容${axis === "x" ? "宽度" : "高度"}依赖 ${child.name} 的同轴约束，请使用固定尺寸或清除约束`);
            }
          }
          const lengths = items.map((child) => size(child, axis).value * (flow === "grid" ? Math.abs(axisScale(child.transform, axis)) : axisScale(child.transform, axis)));
          if (main) {
            const justify = axis === "x" ? l?.align === "justify" : l?.valign === "justify";
            value = lengths.reduce((sum, v) => sum + v, 0) + Math.max(0, items.length - 1) * (justify ? 0 : l?.gap ?? 0);
          } else if (cross) value = Math.max(0, ...lengths);
          else if (flow === "grid") value = gridExtent(n, axis, lengths);
          else value = Math.max(0, ...items.map((child, i) => {
            if (["slider", "progress"].includes(n.type) && n.widget?.skinNodeId === child.id) {
              const bounds = polygonBounds(framePolygon(nodeMatrix({ x: 0, y: 0, width: size(child, "x").value, height: size(child, "y").value }, child.transform), size(child, "x").value, size(child, "y").value));
              return bounds[a.size];
            }
            return (child.layout?.[a.leading] ?? child.frame[axis]) + lengths[i];
          }));
          value += start + end;
        } else if (n.type === "text") {
          const measured = layoutLabel(n, source(n, "x") === "measured" ? null : size(n, "x").value,
            source(n, "y") === "measured" ? null : size(n, "y").value);
          value = measured[axis === "x" ? "width" : "height"];
        } else if (n.type === "input") {
          const font = n.style?.fontSize ?? 14;
          const lines = (n.text || n.widget?.placeholder || "").split("\n");
          const widths = lines.map((line) => [...line].reduce((sum, char) => sum + (char.codePointAt(0)! > 255 ? 1 : 0.56) * font, 0));
          if (axis === "x") value = Math.max(0, ...widths);
          else {
            const wrap = n.widget?.wordWrap !== false && source(n, "x") !== "measured";
            const width = wrap ? Math.max(1, size(n, "x").value) : Infinity;
            value = widths.reduce((sum, widthOfLine) => sum + Math.max(1, Math.ceil(widthOfLine / width)), 0) * font * 1.35;
          }
        } else if (n.type === "image" || n.type === "button") {
          const slot = nodeImageSlot(n), resourcePath = slot?.art?.path ?? (slot?.builtin ? builtinPath(slot.builtin) : n.sliceResource?.path);
          const natural = resourceSizes?.get("@node:" + n.id) ?? slot?.custom ?? (resourcePath ? resourceSizes?.get(resourcePath) ?? (slot?.builtin ? builtinImage(slot.builtin) : undefined) : undefined);
          if (natural) value = natural[a.size];
        }
      }
      if (!Number.isFinite(value) || value < 0) fail(`${n.name}：布局尺寸必须为非负有限数值`);
      const answer = { value, source: s }; sizes.set(key, answer); return answer;
    } finally { computing.delete(key); }
  };
  const gridExtent = (n: GameFlowNode, axis: Axis, lengths: number[]) => {
    const l = n.layout, wrap = l?.wrapCount ?? (n.type === "list" ? 4 : 2);
    const first = (l?.direction ?? "horizontal") === (axis === "x" ? "horizontal" : "vertical");
    const count = first ? Math.min(wrap, lengths.length) : Math.ceil(lengths.length / wrap);
    return count ? count * Math.max(0, ...lengths) + (count - 1) * (l?.[axis === "x" ? "gapX" : "gapY"] ?? 0) : 0;
  };
  const position = (n: GameFlowNode, axis: Axis): number => {
    const a = AXES[axis], l = n.layout, parent = byId.get(n.parentId ?? ""), flow = flowType(parent);
    if (parent?.cellPrefab) return n.frame[axis];
    const rawLength = size(n, axis).value, scale = axisScale(n.transform, axis);
    const length = rawLength * scale, pivot = axisAnchor(n.transform, axis) * length;
    const p = content(parent, axis);
    if (parent && flow !== "free") {
      const items = children.get(parent.id) ?? [], index = items.indexOf(n), pl = parent.layout;
      const lengths = items.map((child) => size(child, axis).value * (flow === "grid" ? Math.abs(axisScale(child.transform, axis)) : axisScale(child.transform, axis)));
      const align = axis === "x" ? pl?.align ?? "left" : pl?.valign ?? "top";
      const factor = ["center", "middle"].includes(align) ? 0.5 : ["right", "bottom"].includes(align) ? 1 : 0;
      if (managedAxis(parent, axis)) {
        if (flow === "grid") {
          const wrap = pl?.wrapCount ?? (parent.type === "list" ? 4 : 2);
          const first = (pl?.direction ?? "horizontal") === (axis === "x" ? "horizontal" : "vertical");
          const cellIndex = first ? index % wrap : Math.floor(index / wrap);
          const extent = gridExtent(parent, axis, lengths);
          if (extent < 0) fail(`${parent.name}：网格尺寸不能为负`);
          return p.start + (p.size - extent) * factor + cellIndex * (Math.max(0, ...lengths) + (pl?.[axis === "x" ? "gapX" : "gapY"] ?? 0)) + pivot - Math.min(0, length);
        }
        const total = lengths.reduce((sum, v) => sum + v, 0), gaps = Math.max(0, lengths.length - 1);
        const gap = align === "justify" ? gaps ? (p.size - total) / gaps : 0 : pl?.gap ?? 0;
        return p.start + (p.size - total - gap * gaps) * factor + lengths.slice(0, index).reduce((sum, v) => sum + v, 0) + index * gap;
      }
      if (!has(n, axis)) return l?.crossAxisMode === "explicit" ? n.frame[axis] : p.start + (p.size - length) * factor;
    }
    if (has(n, axis) && parent && source(parent, axis) === "measured" && (l?.layoutUnit === "percent" || l?.[a.trailing] != null || l?.[a.center] != null)) fail(`${n.name}：相对约束需要父容器固定尺寸`);
    return constrainedPosition(l, axis, p.size, length, p.start, pivot) ?? n.frame[axis];
  };
  const building = new Set<string>();
  const resolve = (n: GameFlowNode): ResolvedNode => {
    const existing = result.nodes.get(n.id); if (existing) return existing;
    if (building.has(n.id)) throw new Error("循环父级");
    building.add(n.id);
    const local = { ...n.frame };
    const sources: { widthSource: SizeSource; heightSource: SizeSource } = { widthSource: "explicit", heightSource: "explicit" };
    for (const axis of ["x", "y"] as const) {
      try {
        const s = size(n, axis); local[AXES[axis].size] = s.value;
        sources[axis === "x" ? "widthSource" : "heightSource"] = s.source;
        local[axis] = position(n, axis);
      } catch (error) {
        local[axis] = n.frame[axis]; local[AXES[axis].size] = n.frame[AXES[axis].size];
        sources[axis === "x" ? "widthSource" : "heightSource"] = "explicit";
        result.issues.push({ nodeId: n.id, message: error instanceof Error ? error.message : String(error) });
      }
      local[axis] += n.layout?.[AXES[axis].positionOffset] ?? 0;
    }
    const parent = byId.get(n.parentId ?? ""), parentGeometry = parent ? resolve(parent) : undefined;
    if (parentGeometry && sliderOwner(page, n)) {
      const bounds = polygonBounds(framePolygon(nodeMatrix({ ...local, x: 0, y: 0 }, n.transform), local.width, local.height));
      const widget = parent!.widget ?? {}, min = widget.min ?? 0, max = widget.max ?? 1;
      const ratio = Math.max(0, Math.min(1, ((widget.value ?? min) - min) / (max - min)));
      const vertical = widget.direction === "vertical";
      local.x = (vertical ? (parentGeometry.local.width - bounds.width) / 2 : Math.max(0, parentGeometry.local.width - bounds.width) * ratio) - bounds.x;
      local.y = (vertical ? Math.max(0, parentGeometry.local.height - bounds.height) * ratio : (parentGeometry.local.height - bounds.height) / 2) - bounds.y;
    }
    if (parentGeometry && parent?.type === "progress" && parent.widget?.skinNodeId === n.id) {
      const fullWidth = Math.max(0, parentGeometry.local.width - (parent.layout?.paddingLeft ?? 0) - (parent.layout?.paddingRight ?? 0));
      local.x = parent.layout?.paddingLeft ?? 0; local.y = parent.layout?.paddingTop ?? 0;
      local.width = fullWidth * (parent.widget?.mode === "circular" ? 1 : progressRatio(parent));
      local.height = Math.max(0, parentGeometry.local.height - local.y - (parent.layout?.paddingBottom ?? 0));
    }
    const parentMatrix = multiply(parentGeometry?.matrix ?? IDENTITY, translation(-(parent?.layout?.scrollX ?? 0), -(parent?.layout?.scrollY ?? 0)));
    const matrix = multiply(parentMatrix, nodeMatrix(local, n.transform));
    const corners = framePolygon(matrix, local.width, local.height), absolute = polygonBounds(corners);
    let clipPolygon = parentGeometry?.clipPolygon;
    if (parent?.cellPrefab && parentGeometry && listScrollType(parent) !== 0) {
      const [left, right] = pad(parent, "x"), [top, bottom] = pad(parent, "y");
      const viewport = framePolygon(multiply(parentGeometry.matrix, translation(left, top)),
        Math.max(0, parentGeometry.local.width - left - right), Math.max(0, parentGeometry.local.height - top - bottom));
      clipPolygon = clipPolygon ? intersectPolygons(clipPolygon, viewport) : viewport;
    }
    if (parent && parentGeometry && (parent.layout?.clipContent ?? parent.type === "panel")) clipPolygon = clipPolygon ? intersectPolygons(clipPolygon, parentGeometry.corners) : parentGeometry.corners;
    const resolved = { local, absolute, matrix, parentMatrix, inverse: inverse(matrix), corners, ...sources, ...(clipPolygon ? { clipPolygon, clip: polygonBounds(clipPolygon) } : {}) };
    result.nodes.set(n.id, resolved); building.delete(n.id); return resolved;
  };
  for (const node of page.nodes) resolve(node);
  result.issues = result.issues.filter((issue, i, all) => all.findIndex((other) => other.nodeId === issue.nodeId && other.message === issue.message) === i);
  return result;
}

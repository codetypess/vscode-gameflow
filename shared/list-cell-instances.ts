import { findCanvasTarget, type CanvasSources } from "./canvas-references";
import { allocateElementId, reserveDocumentElementIds } from "./element-id";
import { listCellPositions, listCellOffset } from "./list-cell-layout";
import type { GameFlowDocument, GameFlowNode, GameFlowPage } from "./model";
import { resolvePageLayout } from "./ui-layout";

/** Each direct prefab child of a bound list owns the sample data for its sibling index. */
export function reconcileListCellInstances(document: GameFlowDocument, sources: CanvasSources, previous = document): GameFlowDocument {
  const reserved = new Set<string>();
  function nextId() {
    if (!reserved.size) reserveDocumentElementIds(document, reserved);
    return allocateElementId(reserved);
  }

  function reconcilePage(page: GameFlowPage) {
    const oldPage = previous.pages.find(item => item.id === page.id);
    const lists = page.nodes.filter(node => node.type === "list" && node.cellPrefab);
    const boundIds = new Set(lists.map(node => node.id));
    const cleared = new Set(oldPage?.nodes.filter(node => node.cellPrefab && !boundIds.has(node.id)).map(node => node.id));
    if (!lists.length && !cleared.size) return page;
    const geometry = resolvePageLayout(page);
    const removed = new Set<GameFlowNode>(), replacements = new Map<GameFlowNode, GameFlowNode>(), added: GameFlowNode[] = [];
    for (const node of page.nodes) {
      if (node.parentId && cleared.has(node.parentId) && node.prefab) removed.add(node);
    }
    for (const list of lists) {
      const ref = list.cellPrefab!;
      const existing = page.nodes.filter(node => node.parentId === list.id && node.prefab);
      const matching = existing.filter(node => {
        const prefab = node.prefab!;
        const same = "source" in ref && prefab.source === ref.source && prefab.documentId === ref.documentId && prefab.pageId === ref.pageId;
        if (!same) removed.add(node);
        return same;
      });
      if ("uuid" in ref) continue;
      const template = findCanvasTarget(document, sources, ref).page;
      if (!template || template.rootType !== "UIBox" || Object.entries(template.layout ?? {}).some(([key,value]) => key !== "layoutUnit" && value != null)) continue;
      const bounds = geometry.nodes.get(list.id)!.local;
      let grid;
      try { grid = listCellPositions(list, bounds, template); }
      catch { continue; } // Keep stored overrides until the template has valid geometry again.
      const count = grid.rows * grid.columns;
      if (count * Math.max(1, template.nodes.length) > 5000) continue;
      for (const extra of matching.slice(count)) removed.add(extra);
      for (let index = 0; index < count; index++) {
        const offset = listCellOffset(grid, index);
        const frame = { x: grid.left + offset.x, y: grid.top + offset.y, width: template.frame.width, height: template.frame.height };
        const row = matching[index];
        if (!row) {
          added.push({ id: nextId(), type: "container", name: template.name + " " + (index + 1), parentId: list.id, frame, prefab: { ...ref } });
        } else if (row.frame.x !== frame.x || row.frame.y !== frame.y || row.frame.width !== frame.width || row.frame.height !== frame.height) {
          replacements.set(row, { ...row, frame });
        }
      }
    }
    if (!removed.size && !replacements.size && !added.length) return page;
    return { ...page, nodes: [...page.nodes.filter(node => !removed.has(node)).map(node => replacements.get(node) ?? node), ...added] };
  }
  const pages = document.pages.map(reconcilePage);
  return pages.some((page,index) => page !== document.pages[index]) ? { ...document, pages } : document;
}

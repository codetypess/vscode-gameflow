import { findCanvasTarget, type CanvasSources } from "./canvas-references";
import { composeCanvasPage } from "./canvas-instances";
import type { CanvasReference, GameFlowDocument, GameFlowNode, GameFlowPage } from "./model";

export type CellReference = NonNullable<GameFlowNode["cellPrefab"]>;
export const cellKey = (ref: CellReference) => "uuid" in ref ? ref.uuid : JSON.stringify([ref.source, ref.documentId, ref.pageId]);

export function checkCellPage(page: GameFlowPage) {
  if (page.rootType !== "UIBox") throw new Error("列表项模板需要 UIBox 画板。");
  if (Object.entries(page.layout ?? {}).some(([key, value]) => key !== "layoutUnit" && value != null))
    throw new Error("列表项画板根节点需要清除相对约束。");
}

export function resolvePrefabPage(document: GameFlowDocument, sources: CanvasSources, ref: CanvasReference, cell = false) {
  const target = findCanvasTarget(document, sources, ref);
  if (!target.page || target.error) throw new Error(target.error ?? "找不到引用画板。");
  if (cell) checkCellPage(target.page);
  const sourceDocument = target.key ? sources[target.key].document! : document;
  const composed = composeCanvasPage(document, target.page, sources, target.key);
  if (composed.errors.size) throw new Error([...composed.errors.values()].join("；"));
  return { document: sourceDocument, page:composed.page, source:target.key };
}

export const resolveCellPage = (document: GameFlowDocument, sources: CanvasSources, ref: CanvasReference) => resolvePrefabPage(document,sources,ref,true);

export { listCellPositions, listCellOffset, listScrollType } from "./list-cell-layout";

import type { CanvasComposition } from "./canvas-instances";
import { findCanvasTarget, type CanvasSources } from "./canvas-references";
import { checkCellPage } from "./list-cell";
import type { GameFlowDocument, GameFlowPage } from "./model";
import type { ComponentPage } from "./page-psd-protocol";
import { psdComponentPlacements } from "./page-sync";

export type ComponentPsdTarget = ComponentPage & { document: GameFlowDocument; page: GameFlowPage };

export function componentPsdTargets(document: GameFlowDocument, sources: CanvasSources, composition: CanvasComposition, includeListTemplates = false) {
  const targets = new Map<string, ComponentPsdTarget>();
  const { components, lists } = psdComponentPlacements(composition);
  for (const id of components.keys()) {
    const instance = composition.info.get(id)!;
    const canvas = instance.source ?? "";
    const owner = canvas ? sources[canvas]?.document : document;
    const page = owner?.pages.find(item => item.id === instance.sourcePageId);
    if (owner && page) targets.set(id, { canvas, documentId: owner.documentId, pageId: page.id, page, document: owner });
  }
  if (includeListTemplates) for (const [id, reference] of lists) {
    if ("uuid" in reference) throw new Error("未定位到列表项模板 " + reference.uuid);
    const { key: canvas, page, error } = findCanvasTarget(document, sources, reference);
    if (!page || error) throw new Error(error ?? "找不到引用画板。");
    checkCellPage(page);
    const owner = canvas ? sources[canvas].document! : document;
    targets.set(id, { canvas, documentId: owner.documentId, pageId: page.id, page, document: owner });
  }
  return targets;
}

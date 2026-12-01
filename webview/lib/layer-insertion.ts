import { inheritedFlag } from "../../shared/editor-ops";
import type { GameFlowNode, GameFlowPage } from "../../shared/model";
import { canHaveChildren, canInsertChildren } from "../../shared/ui-components";

export function layerInsertionTarget(page: GameFlowPage, node?: GameFlowNode, backgroundParentId?: string) {
  const container = node && (canHaveChildren(node) || node.type === "list");
  const parentId = node ? container ? node.id : node.parentId : backgroundParentId;
  const afterId = container ? undefined : node?.id;
  const parent = page.nodes.find(item => item.id === parentId);
  const referenceParent = parentId === undefined ? page.nodes.find(item => item.id === page.componentRootId) : parent;
  const referenceDisabled = !!referenceParent && (!canInsertChildren(page, referenceParent) || inheritedFlag(page, referenceParent, "locked"));
  return { container, parentId, afterId, parent, referenceDisabled };
}

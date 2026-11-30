import { memo, useRef } from "react";
import { descendants, orderedNodes } from "../../shared/editor-ops";
import type { ResourceMode } from "../../shared/image-slots";
import type { GameFlowDocument, GameFlowPage } from "../../shared/model";
import type { PsdAsset } from "../../shared/psd-meta";
import { resolvePageLayout } from "../../shared/ui-layout";
import { SliceResourcesProvider, type Resources } from "../runtime/resource-context";
import { ContainerOutlines } from "./container-outlines";
import { ImportedPageSurface } from "./imported-page-surface";
import { NodeView } from "./node-view";
import { PaintedNodes } from "./psd-paint";

function sameFieldsExcept<T extends object>(a: T, b: T, except: keyof T) {
  const keys = Object.keys(a) as (keyof T)[];
  return keys.length === Object.keys(b).length && keys.every(k => k === except || a[k] === b[k]);
}

/** Page-local layout and resource inputs only. Placement, editing and export use the current document. */
export function usePageContentDocument(document: GameFlowDocument | null) {
  const last = useRef(document);
  const previous = last.current;
  if (previous === document) return document;
  if (document && previous && sameFieldsExcept(document, previous, "pages") && previous.pages.length === document.pages.length &&
    document.pages.every((page, i) => {
      const old = previous.pages[i];
      return page === old || page.frame.width === old.frame.width && page.frame.height === old.frame.height && sameFieldsExcept(page, old, "frame");
    })) return previous;
  last.current = document;
  return document;
}

interface Props {
  page: GameFlowPage;
  resources: Resources;
  mode: ResourceMode;
  source?: PsdAsset;
  errors?: ReadonlyMap<string, string>;
  scopeId: string | null;
  outlines: boolean;
}

export const CanvasPageSurface = memo(function CanvasPageSurface({ page, resources, mode, source, errors, scopeId, outlines }: Props) {
  const scoped = resources.forPage?.(page) ?? resources;
  const geometry = resolvePageLayout(page, scoped.sizes);
  const nodes = orderedNodes(page);
  const active = scopeId ? descendants(page, scopeId) : null;
  const paintedScope = scopeId && mode !== "prefab" && (page.psdImportPreview || source?.importSignature)
    ? geometry.nodes.get(scopeId)?.corners : undefined;
  const background = active ? nodes.filter(node => !active.has(node.id)) : nodes;
  const foreground = active ? nodes.filter(node => active.has(node.id)) : [];
  const draw = (node: GameFlowPage["nodes"][number]) =>
    <NodeView key={node.id} page={page} node={node} referenceError={errors?.get(node.id)} geometry={geometry.nodes.get(node.id)} />;
  return <SliceResourcesProvider value={{ ...scoped, forPage: resources.forPage }}>
    <ImportedPageSurface page={page} mode={mode} source={source}>
      <PaintedNodes nodes={paintedScope ? nodes : background} usesArt={mode === "art"} draw={draw} />
      {outlines && <ContainerOutlines page={page} nodes={background} geometry={geometry} />}
      {active && <div className="canvas-scope-dimmer" aria-hidden="true" style={paintedScope && { clipPath: `polygon(evenodd, 0 0, 100% 0, 100% 100%, 0 100%, 0 0, ${[...paintedScope, paintedScope[0]].map(p => `${p.x}px ${p.y}px`).join(", ")})` }} />}
      {!paintedScope && <PaintedNodes nodes={foreground} usesArt={mode === "art"} draw={draw} />}
      {outlines && active && <ContainerOutlines page={page} nodes={foreground} geometry={geometry} />}
    </ImportedPageSurface>
  </SliceResourcesProvider>;
});

import type { GameFlowNode, GameFlowPage } from "./model";
import { IMAGE_SLOT_FIELDS, type ImageSlotField } from "./image-slots";
import { layerNameKey, psdLayerPath } from "./psd-export";
import { enabledSliceLayers, previewSliceLayers, type PsdAsset, type PsdLayer } from "./psd-meta";
import { psdSlotField } from "./psd-slot-markers";
import { isSliceResourcePath } from "./slice-resources";

export interface PrototypeLayerRef { documentId: string; pageId: string; nodeId: string; slot?: ImageSlotField }
export function prototypeLayerRef(value: unknown): value is PrototypeLayerRef {
  if (!value || typeof value !== "object") return false;
  const ref = value as PrototypeLayerRef;
  return [ref.documentId, ref.pageId, ref.nodeId].every(v => typeof v === "string" && !!v) &&
    (ref.slot === undefined || IMAGE_SLOT_FIELDS.includes(ref.slot));
}

function hierarchyPath<T, K>(item: T, parents: ReadonlyMap<K, T>, parentOf: (item: T) => K | null | undefined, nameOf: (item: T) => string) {
  const names = [layerNameKey(nameOf(item))];
  for (let parent = parentOf(item); parent != null;) {
    const entry = parents.get(parent);
    if (!entry) break;
    names.push(layerNameKey(nameOf(entry)));
    parent = parentOf(entry);
  }
  return JSON.stringify(names.reverse());
}

function matchSlot(layer: PsdLayer, layers: ReadonlyMap<number, PsdLayer>, page: GameFlowPage, documentId: string,
  paths: ReadonlyMap<string, GameFlowNode[]>, nodes: ReadonlyMap<string, GameFlowNode>, preview: boolean):
    { node: GameFlowNode; field: ImageSlotField } | undefined {
  const parent = layer.parentKey === null ? undefined : layers.get(layer.parentKey);
  const marker = psdSlotField(layer.name);
  const ref = layer.metadata.prototype;
  const legacy = prototypeLayerRef(ref) && ref.documentId === documentId && ref.pageId === page.id ? ref : undefined;
  const target = (source: PsdLayer, field: ImageSlotField) => {
    const type = field === "image" ? "image" : "button";
    const path = hierarchyPath(source, layers, item => item.parentKey, item => item.name);
    const exact = paths.get(type + path) ?? [];
    if (exact.length === 1) return { node: exact[0], field };
    const byId = legacy?.slot === field ? nodes.get(legacy.nodeId) : undefined;
    if (byId?.type === type && (!exact.length || exact.includes(byId))) return { node: byId, field };
    if (exact.length && !preview) throw new Error(`页面有多个同路径控件“${JSON.parse(path).join(" / ")}”。`);
  };
  if (marker && parent?.group) return target(parent, marker) ?? target(layer, "image");
  return target(layer, legacy?.slot ?? "image");
}

export function bindPrototypePsd(page: GameFlowPage, documentId: string, asset: PsdAsset, preview = false): GameFlowPage {
  const layers = new Map(asset.layers.map(layer => [layer.key, layer]));
  const nodes = new Map(page.nodes.map(node => [node.id, node]));
  const paths = new Map<string, GameFlowNode[]>();
  for (const node of page.nodes) {
    if (node.type !== "image" && node.type !== "button") continue;
    const path = node.type + hierarchyPath(node, nodes, item => item.parentId, item => item.name);
    const matches = paths.get(path) ?? [];
    matches.push(node);
    paths.set(path, matches);
  }
  const bindings = new Map<string, Map<ImageSlotField, PsdLayer | null>>();
  for (const layer of preview ? previewSliceLayers(asset) : enabledSliceLayers(asset)) {
    const target = matchSlot(layer, layers, page, documentId, paths, nodes, preview);
    if (!target) continue;
    const { node, field } = target;
    const slots = bindings.get(node.id) ?? new Map<ImageSlotField, PsdLayer | null>();
    if (slots.has(field)) {
      if (!preview) throw new Error(`“${node.name}”的 ${layer.name} 对应多个 PSD 图层，请保留一个导出来源。`);
      slots.set(field, null);
    } else slots.set(field, layer);
    bindings.set(node.id, slots);
  }
  return { ...page, nodes: page.nodes.map(node => {
    const result = { ...node };
    for (const field of IMAGE_SLOT_FIELDS) {
      const layer = bindings.get(node.id)?.get(field);
      const slot = node[field];
      if (layer) {
        const path = preview ? psdPreviewPath(asset, layer) : psdLayerPath(asset, layer);
        if (!isSliceResourcePath(path)) throw new Error("切图资源路径无效。");
        result[field] = { ...slot, art: { path, source: { documentId: asset.documentId, layerId: layer.metadata.layerId } } };
      } else if (slot?.art) {
        result[field] = slot.custom ? { custom: slot.custom } : slot.builtin ? { builtin: slot.builtin }
          : preview && field === "image" && node.imageData ? undefined : null;
      }
    }
    return result;
  }) };
}

export function psdPreviewPath(asset: PsdAsset, layer: PsdLayer): string {
  try {
    const path = psdLayerPath(asset, layer);
    if (isSliceResourcePath(path)) return path;
  } catch { /* The export settings may be incomplete while editing. */ }
  return `unclassified/psd_layer_${layer.key}.png`;
}

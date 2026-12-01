import { readPsd, type Layer, type LinkedFile } from "ag-psd";
import { resourceUuid } from "./laya-meta";
import type { ComponentPage } from "./page-psd-protocol";
import { parsePsdBinary } from "./psd-binary";
import { isPsdLayerPath, nextPsdLayerPath } from "./psd-binding-source";
import { psdComponentSource, type PsdComponentSource, type PsdLayerMeta } from "./psd-meta";
import { createPsdStructure } from "./psd-structure";

export function embeddedPsdFiles(files: LinkedFile[] | undefined) {
  return new Map((files ?? []).filter(file => !file.linkedFile &&
    file.data?.[0] === 56 && file.data[1] === 66 && file.data[2] === 80 && file.data[3] === 83).map(file => [file.id, file]));
}

interface EmbeddedPsd {
  path: string;
  name: string;
  linkedId: string;
  bytes: Uint8Array;
  origin?: PsdComponentSource;
  referencedTemplate?: boolean;
}

function walkEmbeddedPsds(bytes: Uint8Array, visit: (entry: EmbeddedPsd) => boolean,
  options: { prefix?: string; match?: readonly string[]; depth?: number; includeOrigin?: boolean; continueScan?: () => boolean } = {}) {
  const { prefix = "", match, depth = 0, includeOrigin, continueScan } = options;
  if (depth >= 32 || continueScan?.() === false) return;
  const raw = parsePsdBinary(bytes);
  if (!raw.layers.some(layer => layer.blocks.some(block => ["SoLd", "SoLE", "PlLd"].includes(block.key)))) return;
  const psd = readPsd(bytes, { skipLayerImageData: true, skipCompositeImageData: true, skipThumbnail: true });
  const files = embeddedPsdFiles(psd.linkedFiles);
  const metadata = new Map(includeOrigin ? raw.layers.map(layer =>
    [layer.nativeId, layer.metadata as PsdLayerMeta | undefined] as const) : []);
  function walk(children: Layer[], prefix: string, match?: readonly string[]) {
    const counts = new Map<string, number>();
    for (const layer of children.slice().reverse()) {
      if (continueScan?.() === false) return;
      const path = nextPsdLayerPath(layer.name ?? "", counts, prefix);
      const segment = path.slice(prefix.length + (prefix ? 1 : 0));
      if (match && segment !== match[0]) continue;
      const rest = match?.slice(1);
      if (layer.children && (!rest || rest.length)) walk(layer.children, path, rest);
      const placed = layer.placedLayer;
      const file = placed && !placed.external ? files.get(placed.id) : undefined;
      if (!file?.data || !isPsdLayerPath(path)) continue;
      try { parsePsdBinary(file.data); } catch { continue; }
      const meta = metadata.get(layer.id ?? null);
      const entry = { path, name: file.name || (layer.name || "未命名") + ".psd", linkedId: file.id, bytes: file.data,
        origin: psdComponentSource(meta?.componentSource), referencedTemplate: meta?.referencedTemplate === true };
      if (!rest?.length) {
        const expand = visit(entry);
        if (rest || !expand) continue;
      }
      walkEmbeddedPsds(file.data, visit, { ...options, prefix: path, match: rest, depth: depth + 1 });
    }
  }
  walk(psd.children ?? [], prefix, match);
}

export function hasEmbeddedPsd(bytes: Uint8Array) {
  let found = false;
  walkEmbeddedPsds(bytes, () => { found = true; return false; }, { continueScan: () => !found });
  return found;
}

export function readEmbeddedPsd(bytes: Uint8Array, layerPath: string) {
  let found: EmbeddedPsd | undefined;
  const match = layerPath.split("/").map(part => part.replace(/%[0-9a-f]{2}/gi, escape => escape.toUpperCase()));
  walkEmbeddedPsds(bytes, entry => { found = entry; return false; }, { match });
  if (!found) throw new Error("找不到可读取的 PSD 智能对象：" + layerPath);
  return found;
}

const componentKey = (component: Pick<ComponentPage, "documentId" | "pageId">) =>
  JSON.stringify([component.documentId, component.pageId]);

function findGeneratedComponentObjects(bytes: Uint8Array, targets: readonly ComponentPage[], referencedOnly = false) {
  const pending = new Set(targets.map(componentKey));
  const objects = new Map<string, EmbeddedPsd>();
  if (pending.size) walkEmbeddedPsds(bytes, entry => {
    const key = entry.origin && componentKey(entry.origin);
    if (key && (!referencedOnly || entry.referencedTemplate) && pending.delete(key)) objects.set(key, entry);
    return entry.referencedTemplate || !!key && !referencedOnly;
  }, { includeOrigin: true, continueScan: () => pending.size > 0 });
  return (target: ComponentPage) => objects.get(componentKey(target));
}

export function generatedComponentObjects(bytes: Uint8Array, targets: readonly ComponentPage[]) {
  const find = findGeneratedComponentObjects(bytes, targets);
  return (target: ComponentPage) => {
    const object = find(target);
    if (!object) throw new Error("生成的 PSD 缺少组件智能对象：" + target.pageId);
    return object;
  };
}

export function regeneratedComponentObjects(bytes: Uint8Array, targets: readonly ComponentPage[]) {
  const find = findGeneratedComponentObjects(bytes, targets, true);
  return async (target: ComponentPage, layerPath: string, documentId: string, expectedHash: string,
    hash: (bytes: Uint8Array) => string | Promise<string>) => {
    const entry = find(target) ?? readEmbeddedPsd(bytes, layerPath);
    const actualHash = await hash(entry.bytes);
    if (actualHash !== expectedHash) throw new Error("组件 PSD 的内嵌内容已变化。");
    embeddedPsdAsset(entry, actualHash, documentId);
    return entry;
  };
}

export function embeddedPsdAsset(entry: EmbeddedPsd, sourceHash: string, expected?: string) {
  const asset = createPsdStructure(parsePsdBinary(entry.bytes), entry.name, sourceHash);
  const documentId = asset.hasEmbeddedIdentity ? asset.documentId : resourceUuid("smart-object:" + entry.linkedId);
  if (expected && expected !== documentId) throw new Error("智能对象的 PSD 身份已变化，请重新绑定。");
  if (asset.hasEmbeddedIdentity) return asset;
  return { ...asset, documentId, layers: asset.layers.map(layer => ({
    ...layer, metadata: { ...layer.metadata, documentId,
      layerId: resourceUuid(documentId + ":" + (layer.nativeId ? "id:" + layer.nativeId : "key:" + layer.key)) },
  })) };
}

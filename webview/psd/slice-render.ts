import { enabledSliceLayers, previewSliceLayers, sliceRegion, type NineGrid, type PsdAsset, type SliceRegion } from "../../shared/psd-meta";
import { exportLayerName, makeSliceExportBatch, MAX_EXPORT_BYTES, psdLayerPath, sliceExportIssues, sliceExportLayers, type SliceProductGeometry } from "../../shared/psd-export";
import { psdPreviewPath } from "../../shared/psd-prototype";
import { builtinSlice, builtinSliceDescription } from "../../shared/psd-builtin";
import { builtinImage } from "../../shared/builtin-image";
import { compactNineGrid } from "../../shared/nine-grid";
import { needsPhotoCraft, renderedSliceLayer } from "../../shared/psd-slice-source";
import { hasPhotoCraftHost, photoCraftPixels } from "./photocraft";
import type { SliceResourceDescription, SliceResourceState } from "../../shared/slice-resources";

export type SliceProduct = SliceResourceState<HTMLCanvasElement>;
const products = new Map<string, { stamp: string; result: Promise<Map<number, SliceProduct>> }>();
export function clearSliceProducts() { products.clear(); }
export function sliceGenerationStamp(asset: PsdAsset): string {
  return JSON.stringify([asset.documentId, asset.sourceHash, asset.name, asset.atlasName, asset.independentDirectory, asset.layers.map(l => [l.key, l.parentKey, l.name, l.metadata.layerId, l.config, l.limitation])]);
}
/** Cache the actual generated canvases by PSD layer. */
export function generateSliceProducts(asset: PsdAsset, preview = false): Promise<Map<number, SliceProduct>> {
  const native = hasPhotoCraftHost();
  const cacheKey = JSON.stringify([asset.documentId, asset.sourceUri, asset.name, preview, native]);
  const stamp = sliceGenerationStamp(asset), cached = products.get(cacheKey);
  if (cached?.stamp === stamp) return cached.result;
  const result = (async () => {
    const entries = new Map<number, SliceProduct>();
    const issues = preview ? [] : sliceExportIssues(asset, native);
    const layers = preview ? previewSliceLayers(asset) : sliceExportLayers(asset);
    for (const layer of layers) {
      const { width, height } = sliceRegion(layer);
      const description: SliceResourceDescription = { path: preview ? psdPreviewPath(asset, layer) : psdLayerPath(asset, layer), width, height, nineGrid: layer.config.nineGrid,
        source: { documentId: asset.documentId, psdName: asset.name, sourceHash: asset.sourceHash }, layerId: layer.metadata.layerId, layerName: exportLayerName(asset, layer), shared: layer.config.shared === true };
      try {
        const issue = issues.filter(i => i.keys.includes(layer.key));
        if (issue.length) throw new Error(issue.map(i => i.message).join("\n"));
        const builtin = builtinSlice(layer);
        if (builtin) {
          const image = builtinImage(builtin.id)!;
          const source = await loadSliceImage(image.dataUri);
          const pixels = document.createElement("canvas");
          pixels.width = image.width; pixels.height = image.height;
          pixels.getContext("2d")!.drawImage(source, 0, 0);
          entries.set(layer.key, { status: "ready", description: builtinSliceDescription(builtin), pixels });
          continue;
        }
        const renderNative = needsPhotoCraft(layer, native) && (!preview || layer.config.enabled && native || !layer.image);
        const rendered = renderNative ? renderedSliceLayer(layer, await photoCraftPixels(asset, layer)) : layer;
        const source = await loadSliceImage(rendered.image!);
        if (source.naturalWidth !== rendered.width || source.naturalHeight !== rendered.height) throw new Error("图层像素尺寸与 PSD 描述不一致。");
        const { pixels, geometry } = sliceImageProduct(source, sliceRegion(rendered), layer.config.nineGrid);
        entries.set(layer.key, { status: "ready", description: { ...description, ...geometry }, pixels });
      } catch (error) { entries.set(layer.key, { status: "error", description, error: error instanceof Error ? error.message : String(error) }); }
    }
    return entries;
  })();
  products.set(cacheKey, { stamp, result });
  const invalidate = () => { if (products.get(cacheKey)?.result === result) products.delete(cacheKey); };
  void result.then(entries => { if ([...entries.values()].some(entry => entry.status === "error")) invalidate(); }, invalidate);
  if (products.size > 32) products.delete(products.keys().next().value!);
  return result;
}

/** Each enabled layer resolves to the one exported image for its final path. */
export async function exportedSliceProductsByLayer(asset: PsdAsset): Promise<Map<number, SliceProduct>> {
  const products = await generateSliceProducts(asset);
  const byPath = new Map(Array.from(products.values(), product => [product.description!.path, product]));
  const mapped = new Map<number, SliceProduct>();
  for (const layer of enabledSliceLayers(asset)) {
    const product = byPath.get(psdLayerPath(asset, layer));
    if (product) mapped.set(layer.key, product);
  }
  return mapped;
}

/** One rendering path for previews, nine-grid sampling and exported PNGs. */
export function sliceImageCanvas(source: HTMLImageElement, region: SliceRegion, canvas = document.createElement("canvas")): HTMLCanvasElement {
  canvas.width = region.width; canvas.height = region.height;
  const ctx = canvas.getContext("2d"); if (!ctx) throw new Error("无法创建切图画布。");
  ctx.drawImage(source, -region.x, -region.y);
  return canvas;
}
export function loadSliceImage(image: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const source = new Image(); source.onload = () => resolve(source); source.onerror = () => reject(new Error("切图图片读取失败。")); source.src = image;
  });
}

export function sliceImageProduct(source: HTMLImageElement, region: SliceRegion, nineGrid: NineGrid | null): { pixels: HTMLCanvasElement; geometry: SliceProductGeometry } {
  const canvas = sliceImageCanvas(source, region);
  const { width, height } = canvas;
  if (!nineGrid) return { pixels: canvas, geometry: { width, height, nineGrid } };
  const data = canvas.getContext("2d")!.getImageData(0, 0, width, height).data;
  const plan = compactNineGrid(new Uint32Array(data.buffer, data.byteOffset, width * height), width, height, nineGrid);
  const geometry = { width: plan.width, height: plan.height, nineGrid: plan.nineGrid };
  if (width === plan.width && height === plan.height) return { pixels: canvas, geometry };
  const pixels = document.createElement("canvas"); pixels.width = plan.width; pixels.height = plan.height;
  const ctx = pixels.getContext("2d"); if (!ctx) throw new Error("无法创建压缩切图画布。");
  for (const y of plan.rows) for (const x of plan.columns) {
    ctx.drawImage(canvas, x.src, y.src, x.length, y.length, x.dst, y.dst, x.length, y.length);
  }
  return { pixels, geometry: { ...geometry, logicalSize: { width, height } } };
}

export async function renderSliceExportBatch(asset: PsdAsset) {
  const issues = sliceExportIssues(asset, hasPhotoCraftHost()); if (issues.length) throw new Error(issues.map(i => i.message).join("\n"));
  const images = new Map<number, { image: string; geometry: SliceProductGeometry }>();
  let bytes = 0;
  for (const [key, product] of await generateSliceProducts(asset)) {
    if (product.status !== "ready") throw new Error(product.status === "error" ? product.error : "切图尚未生成。");
    const builtin = builtinSlice(asset.layers.find(layer => layer.key === key)!);
    const image = builtin ? builtinImage(builtin.id)!.dataUri : product.pixels.toDataURL("image/png");
    bytes += image.length * .75;
    if (bytes > MAX_EXPORT_BYTES) throw new Error("切图总数据超过 48 MB，请分批导出。");
    images.set(key, { image, geometry: product.description });
  }
  return makeSliceExportBatch(asset, images);
}

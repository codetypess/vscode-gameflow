import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { PsdAsset, PsdLayer } from "../../shared/psd-meta";
import { effectiveExportName, sliceExportLayers } from "../../shared/psd-export";
import { generateSliceProducts, sliceGenerationStamp, type SliceProduct } from "./slice-render";

const TILE = { width: 192, height: 196, gap: 16, padding: 16, header: 36 };
export function sliceGalleryPlan(asset: PsdAsset) {
  let layers: PsdLayer[] = [], error: string | undefined;
  try { layers = sliceExportLayers(asset); }
  catch (cause) { error = cause instanceof Error ? cause.message : String(cause); }
  const columns = Math.max(1, Math.min(6, Math.ceil(Math.sqrt(layers.length * .6))));
  const rows = Math.max(1, Math.ceil(layers.length / columns));
  return { layers, error, columns, width: columns * (TILE.width + TILE.gap) - TILE.gap + TILE.padding * 2,
    height: rows * (TILE.height + TILE.gap) - TILE.gap + TILE.padding * 2 + TILE.header };
}

function ProductImage({ product, name }: { product: Extract<SliceProduct, { status: "ready" }>; name: string }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  useLayoutEffect(() => {
    const target = canvas.current;
    if (!target) return;
    target.width = product.pixels.width; target.height = product.pixels.height;
    target.getContext("2d")?.drawImage(product.pixels, 0, 0);
  }, [product]);
  return <canvas ref={canvas} role="img" aria-label={`${name} 切后预览`} />;
}

export function PsdSliceGallery({ asset, plan, selectedKey, active, onSelect }: {
  asset: PsdAsset; plan: ReturnType<typeof sliceGalleryPlan>; selectedKey: number | null;
  active: boolean; onSelect: (key: number) => void;
}) {
  const [attempt, setAttempt] = useState(0);
  const [result, setResult] = useState<{ asset: PsdAsset; stamp: string; attempt: number; products?: Map<number, SliceProduct>; error?: string }>();
  const stamp = sliceGenerationStamp(asset);
  useEffect(() => {
    if (!active || plan.error || !plan.layers.length) return;
    let alive = true;
    void generateSliceProducts(asset).then(products => {
      if (alive) setResult({ asset, stamp, attempt, products });
    }, cause => {
      if (alive) setResult({ asset, stamp, attempt, error: cause instanceof Error ? cause.message : String(cause) });
    });
    return () => { alive = false; };
  }, [asset, stamp, attempt, active, plan]);
  const current = result?.asset === asset && result.stamp === stamp && result.attempt === attempt ? result : undefined;
  const failed = current?.error || Array.from(current?.products?.values() ?? []).some(product => product.status === "error");
  return <div className="psd-slice-gallery" role="list" aria-label="切图散图" aria-busy={!!plan.layers.length && !plan.error && !current}>
    {plan.error || !plan.layers.length ? <div className="psd-gallery-empty" role={plan.error ? "alert" : "status"}>
      <strong>{plan.error ?? "尚未标记切图"}</strong>{!plan.error && <span>在左侧勾选需要导出的图层</span>}
    </div> : <>
      <div className="psd-gallery-status" role="status">
        <span>{failed ? "部分切图生成失败" : current ? `${plan.layers.length} 张切图` : "正在生成切图…"}</span>
        {failed && <button className="psd-canvas-controls" type="button" aria-label="重新生成切图" onClick={() => setAttempt(value => value + 1)}>重试</button>}
      </div>
      {plan.layers.map((layer, index) => {
        const product = current?.products?.get(layer.key);
        const error = current?.error ?? (product?.status === "error" ? product.error : undefined);
        const name = effectiveExportName(asset, layer);
        const description = product?.description;
        return <div key={layer.key} role="listitem" className="psd-gallery-cell" style={{
          left: TILE.padding + index % plan.columns * (TILE.width + TILE.gap),
          top: TILE.padding + TILE.header + Math.floor(index / plan.columns) * (TILE.height + TILE.gap),
          width: TILE.width, height: TILE.height,
        }}>
          <button type="button" className="psd-gallery-item" data-slice-key={layer.key} aria-label={`切图：${name}`} aria-pressed={selectedKey === layer.key}
            title={error ?? description?.path ?? layer.name} onClick={() => onSelect(layer.key)}>
            <span className="psd-gallery-image checkerboard">
              {product?.status === "ready" ? <ProductImage product={product} name={name} /> : <span className={error ? "psd-warning" : undefined}>{error ?? "生成中…"}</span>}
            </span>
            <span className="psd-gallery-name">{name}</span>
            <small>{description ? `${description.width} × ${description.height}` : layer.name}</small>
          </button>
        </div>;
      })}
    </>}
  </div>;
}

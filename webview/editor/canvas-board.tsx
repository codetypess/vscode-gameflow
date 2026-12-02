import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { flushSync } from "react-dom";
import type { Frame } from "../../shared/model";
import type { ResourceMode } from "../../shared/image-slots";
import { bitmapSize, maxPreviewEdge, pageArtworkPending, rasterizePage, snapshotBounds, waitForPageArtwork } from "./page-snapshot";
import type { PagePreviewQueue } from "./page-preview-queue";
import { encodePreview, readPreview, writePreview } from "./page-preview-cache";

interface BoardProps {
  id: string;
  frame: Frame;
  prototype?: Frame;
  foreground?: { src: string; stamp: string };
  editing: boolean;
  selected: boolean;
  inactive: boolean;
  live: boolean;
  queue: PagePreviewQueue;
  mode: ResourceMode;
  version: string;
  pixels: number;
  zoom: number;
  generation: string;
  waiting?: boolean;
  requestArtwork?: () => void;
  digest: (foregroundKey?: string) => Promise<string | undefined>;
  checkerboard: boolean;
  caption: ReactNode;
  status: ReactNode;
  children: ReactNode;
}

interface Bitmap { version: string; foregroundKey?: string; canvas: HTMLCanvasElement; fullImage?: string; checkerboard: boolean }

function makeThumbnail(source: HTMLImageElement | HTMLCanvasElement, size: { width: number; height: number }) {
  if (source instanceof HTMLCanvasElement && source.width === size.width && source.height === size.height) return source;
  const canvas = document.createElement("canvas");
  canvas.width = size.width; canvas.height = size.height;
  const ctx = canvas.getContext("2d")!;
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(source, 0, 0, size.width, size.height);
  return canvas;
}

export function CanvasBoard({ id, frame, prototype, foreground, editing, selected, inactive, live, queue, mode, version, pixels, zoom, generation, waiting, requestArtwork, digest, checkerboard, caption, status, children }: BoardProps) {
  const board = useRef<HTMLElement>(null);
  const holder = useRef<HTMLDivElement>(null);
  const cache = useRef(new Map<ResourceMode, Bitmap>());
  const [rendering, setRendering] = useState<AbortSignal | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const [artworkPending, setArtworkPending] = useState(false);
  const [, showCached] = useState(0);
  const layer = prototype && foreground && { frame: prototype, src: foreground.src };
  const foregroundKey = prototype && foreground && JSON.stringify([foreground.stamp, prototype.x, prototype.y, prototype.width, prototype.height]);
  const cachedPicture = cache.current.get(mode);
  const picture = cachedPicture?.foregroundKey === foregroundKey ? cachedPicture : undefined;
  const enabled = !live && !inactive && !editing && !status;
  const ready = picture?.version === version;
  const fallback = failed === version;
  const { width, height } = frame;
  const bounds = snapshotBounds(frame, layer?.frame);

  // Editing keeps the real controls mounted so PSD layer products can finish
  // loading. Cover both the binding request and the final rendered image phase.
  useLayoutEffect(() => {
    const element = board.current;
    if (!editing || inactive || !element) return;
    const check = () => {
      const surface = element.querySelector<HTMLElement>(":scope > .page-surface");
      setArtworkPending(!surface || pageArtworkPending(surface));
    };
    const observer = new MutationObserver(check);
    observer.observe(element, { subtree: true, childList: true, attributes: true,
      attributeFilter: ["data-preview-loading", "data-resource-status", "src"] });
    element.addEventListener("load", check, true);
    element.addEventListener("error", check, true);
    check();
    return () => {
      observer.disconnect();
      element.removeEventListener("load", check, true);
      element.removeEventListener("error", check, true);
    };
  }, [editing, inactive, version]);

  useLayoutEffect(() => {
    for (const [key, entry] of cache.current) {
      if (entry.canvas.width * entry.canvas.height > pixels) cache.current.delete(key);
    }
  }, [pixels]);

  useLayoutEffect(() => {
    if (!enabled || waiting || ready || fallback || !board.current) return;
    return queue.enqueue(board.current, async signal => {
      try {
        const key = await digest(foregroundKey);
        signal.throwIfAborted();
        const fullSize = bitmapSize(bounds, maxPreviewEdge ** 2);
        const smallSize = bitmapSize(bounds, pixels);
        const needsFullImage = smallSize.width < fullSize.width || smallSize.height < fullSize.height;
        const cached = key ? await readPreview(key, fullSize, generation) : undefined;
        signal.throwIfAborted();
        if (cached) {
          const canvas = makeThumbnail(cached.image, smallSize);
          canvas.dataset.previewSource = "disk";
          cache.current.set(mode, { canvas, fullImage: needsFullImage ? cached.image.src : undefined, version, foregroundKey, checkerboard: cached.checkerboard ?? checkerboard });
          flushSync(() => showCached(n => n + 1));
          return;
        }
        if (requestArtwork) { requestArtwork(); return; }
        flushSync(() => setRendering(signal));
        const surface = board.current!.querySelector<HTMLElement>(".preview-stage > .page-surface")!;
        await waitForPageArtwork(surface, signal);
        const original = await rasterizePage(surface, { width, height }, maxPreviewEdge ** 2, layer);
        signal.throwIfAborted();
        const persist = key && !surface.querySelector('[data-resource-status="error"], [data-preview-fallback-error], .reference-error-label, .slice-resource-error');
        const src = needsFullImage || persist ? await encodePreview(original) : undefined;
        if (!signal.aborted) {
          const canvas = makeThumbnail(original, smallSize);
          canvas.dataset.previewSource = "render";
          const grid = surface.classList.contains("checkerboard");
          cache.current.set(mode, { version, foregroundKey, canvas, fullImage: needsFullImage ? src : undefined, checkerboard: grid });
          if (key && persist && src) void writePreview(key, src, generation, grid).catch(() => {});
        }
      } catch {
        if (!signal.aborted) setFailed(version);
      } finally {
        if (!signal.aborted) flushSync(() => setRendering(null));
      }
    });
  }, [queue, enabled, waiting, ready, fallback, version, foregroundKey, width, height, mode, pixels, generation, !!requestArtwork]);

  const displayScale = zoom * window.devicePixelRatio;
  const showFullImage = picture?.fullImage && (bounds.width * displayScale > picture.canvas.width + 1 || bounds.height * displayScale > picture.canvas.height + 1);
  useLayoutEffect(() => {
    const el = holder.current;
    if (!el || !picture) return;
    el.replaceChildren(picture.canvas);
    if (!showFullImage || !picture.fullImage) return;
    const src = picture.fullImage;
    let image: HTMLImageElement | undefined;
    const observer = new IntersectionObserver(([entry]) => {
      if (!entry.isIntersecting) {
        image = undefined;
        el.replaceChildren(picture.canvas);
      } else if (!image) {
        const next = new Image();
        image = next;
        next.alt = "";
        next.draggable = false;
        next.dataset.previewSource = picture.canvas.dataset.previewSource;
        next.src = src;
        void next.decode().then(() => { if (image === next) el.replaceChildren(next); }, () => {});
      }
    }, { root: el.closest(".canvas-viewport"), rootMargin: "160px" });
    observer.observe(el);
    return () => { image = undefined; observer.disconnect(); };
  }, [picture, enabled, fallback, showFullImage]);
  const drawing = rendering && !rendering.aborted;
  const editLoading = editing && !status && (waiting || artworkPending);
  return <article ref={board} data-page-id={id} hidden={inactive} aria-busy={editLoading || undefined} data-preview-assets-loading={waiting || undefined} data-preview-blocked={status ? true : undefined}
    className={`page-group${prototype ? " has-prototype-frame" : ""}${editing ? " page-editing" : ""}${selected ? " page-selected" : ""}`}
    style={{ left: editing ? 0 : frame.x, top: editing ? 0 : frame.y, width, height }}>
    {prototype ? <div className="prototype-frame" style={{ left: prototype.x, top: prototype.y, width: prototype.width, height: prototype.height }}>
      {caption}
    </div> : caption}
    {!inactive && (editing || live || fallback ? children : enabled && <>
      {picture && layer && picture.checkerboard && <div className="page-preview-image checkerboard" aria-hidden="true" />}
      {picture && <div ref={holder} aria-hidden="true" data-preview-mode={mode} data-preview-ready={ready}
        className={"page-preview-image" + (picture.checkerboard && !layer ? " checkerboard" : "")}
        style={layer ? { left: bounds.x, top: bounds.y, right: "auto", bottom: "auto", width: bounds.width, height: bounds.height } : undefined} />}
      {!ready && <div className={"page-preview-loading" + (picture ? " updating" : "")} role="img" aria-label={picture ? "正在更新画板预览" : "正在生成画板预览"} />}
      {drawing && <div className="preview-stage" aria-hidden="true">{children}</div>}
    </>)}
    {!inactive && prototype && foreground && (!enabled || fallback || !picture) && <img className="prototype-foreground" src={foreground.src} alt="" draggable={false} decoding="async"
      style={{ left: prototype.x, top: prototype.y, width: prototype.width, height: prototype.height }} />}
    {!inactive && status}
    {!inactive && editLoading && <div className="page-edit-loading" role="status" aria-label="正在加载画板"
      onPointerDown={event => event.stopPropagation()} onDoubleClick={event => event.stopPropagation()} onContextMenu={event => { event.preventDefault(); event.stopPropagation(); }}>
      <div style={{ transform: `scale(${Math.min(1 / zoom, width / 180, height / 70)})` }}><span aria-hidden="true" />正在加载画板…</div>
    </div>}
  </article>;
}

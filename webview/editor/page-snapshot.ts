import type { Frame } from "../../shared/model";

export interface PageForeground { frame: Frame; src: string }

export function snapshotBounds(frame: { width: number; height: number }, foreground?: Frame): Frame {
  if (!foreground) return { x: 0, y: 0, width: frame.width, height: frame.height };
  const x = Math.min(0, foreground.x), y = Math.min(0, foreground.y);
  return { x, y, width: Math.max(frame.width, foreground.x + foreground.width) - x,
    height: Math.max(frame.height, foreground.y + foreground.height) - y };
}

// Class rules and inherited values used by the page surface must travel with the
// detached image. Node transforms, clipping and PSD filter references are inline.
const surfaceStyles = [
  "position", "inset", "width", "height", "box-sizing", "display", "overflow",
  "padding", "margin", "border", "border-radius", "background-color", "color",
  "font-family", "font-size", "font-weight", "font-style", "line-height",
  "white-space", "text-align", "text-decoration", "align-items", "justify-content",
  "flex-direction", "object-fit", "max-width", "vertical-align", "isolation"
];

function copyContent(source: Node, preview: boolean): Node {
  if (!(source instanceof HTMLElement)) {
    const copy = source.cloneNode(true);
    if (source instanceof SVGSVGElement && copy instanceof SVGSVGElement) {
      const style = getComputedStyle(source);
      for (const name of ["position", "inset", "width", "height", "overflow", "color"]) copy.style.setProperty(name, style.getPropertyValue(name));
    }
    return copy;
  }
  const copy = source instanceof HTMLCanvasElement ? new Image() : source.cloneNode(false) as HTMLElement;
  if (source instanceof HTMLCanvasElement && copy instanceof HTMLImageElement) {
    copy.src = source.toDataURL("image/png");
  }
  const style = getComputedStyle(source);
  for (const property of surfaceStyles) copy.style.setProperty(property, style.getPropertyValue(property));
  for (const child of source.childNodes) {
    if (preview || !(child instanceof Element && child.matches(".container-outlines"))) copy.append(copyContent(child, preview));
  }
  return copy;
}

export function pageArtworkPending(surface: HTMLElement) {
  return surface.matches("[data-preview-loading]") || !!surface.querySelector('[data-resource-status="loading"]') ||
    Array.from(surface.querySelectorAll("img")).some(image => !image.complete);
}

export async function waitForPageArtwork(surface: HTMLElement, signal?: AbortSignal) {
  const deadline = performance.now() + 18000;
  do {
    await new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
    signal?.throwIfAborted();
    if (!surface.isConnected) throw new Error("画板已关闭。");
    if (!surface.closest("[data-preview-assets-loading]") && !pageArtworkPending(surface)) return;
  } while (performance.now() < deadline);
  throw new Error("画板图片正在加载，请稍后重试。");
}

// Reuse the Webview's class rules for previews. Reading computed geometry for every
// descendant of a complex board forces layout during a drag.
let previewCss: { text: string; variables: string[] } | undefined;
function clonePreview(surface: HTMLElement) {
  if (!previewCss) {
    const text = Array.from(document.styleSheets).flatMap(sheet => {
      try { return Array.from(sheet.cssRules, rule => rule.cssText); } catch { return []; }
    }).join("\n");
    if (!text.includes(".node-body")) return copyContent(surface, true) as HTMLElement;
    previewCss = { text, variables: [...new Set(Array.from(text.matchAll(/var\(\s*(--[\w-]+)/g), match => match[1]))] };
  }
  const copy = surface.cloneNode(true) as HTMLElement;
  const computed = getComputedStyle(surface);
  for (const name of ["color", "font-family", "font-size", "font-weight", "line-height", "color-scheme", ...previewCss.variables]) {
    const value = computed.getPropertyValue(name);
    if (value) copy.style.setProperty(name, value);
  }
  const originals = surface.querySelectorAll("canvas");
  copy.querySelectorAll("canvas").forEach((el, index) => {
    const image = document.createElement("img");
    for (const attr of el.attributes) image.setAttribute(attr.name, attr.value);
    image.src = originals[index].toDataURL();
    el.replaceWith(image);
  });
  const rules = document.createElement("style");
  rules.textContent = previewCss.text;
  copy.prepend(rules);
  return copy;
}

export const maxPreviewEdge = 1536;
export function bitmapSize(frame: { width: number; height: number }, previewPixels?: number) {
  const width = Math.max(1, Math.round(frame.width)), height = Math.max(1, Math.round(frame.height));
  const scale = previewPixels === undefined ? 1 : Math.min(1, maxPreviewEdge / Math.max(width, height), Math.sqrt(previewPixels / (width * height)));
  return { width: Math.max(1, Math.floor(width * scale)), height: Math.max(1, Math.floor(height * scale)) };
}

export async function rasterizePage(surface: HTMLElement, frame: { width: number; height: number }, previewPixels?: number, foreground?: PageForeground) {
  if (surface.parentElement?.hasAttribute("data-preview-blocked")) throw new Error("当前画板的资源预览尚不可用，可切换到原型资源后保存快照。");
  if (surface.querySelector('[data-resource-status="loading"]')) throw new Error("画板图片正在加载，请稍后再保存快照。");

  const page = foreground ? frame : bitmapSize(frame);
  const content = previewPixels === undefined ? copyContent(surface, false) as HTMLElement : clonePreview(surface);
  if (surface.classList.contains("checkerboard")) content.style.background = "transparent";
  // PSD text can contain control characters (for example ETX). HTML accepts them,
  // but XML 1.0 rejects the entire SVG image. Only sanitize the exported snapshot.
  const markup = new XMLSerializer().serializeToString(content).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/g, "");
  const bounds = snapshotBounds(page, foreground?.frame);
  const { width: bitmapWidth, height: bitmapHeight } = bitmapSize(bounds, previewPixels);
  const viewBox = `${bounds.x} ${bounds.y} ${bounds.width} ${bounds.height}`;
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${bitmapWidth}" height="${bitmapHeight}" viewBox="${viewBox}" preserveAspectRatio="none"><foreignObject width="${page.width}" height="${page.height}">${markup}</foreignObject></svg>`;
  const image = new Image();
  // A self-contained data image keeps the output canvas readable in the Webview.
  image.src = "data:image/svg+xml;charset=utf-8," + encodeURIComponent(svg);
  await image.decode();
  const canvas = document.createElement("canvas");
  canvas.width = bitmapWidth;
  canvas.height = bitmapHeight;
  const context = canvas.getContext("2d");
  if (!context) throw new Error("无法创建此尺寸的画板快照。");
  context.drawImage(image, 0, 0);
  if (foreground) {
    const overlay = new Image();
    overlay.src = foreground.src;
    try { await overlay.decode(); }
    catch { throw new Error("无法读取默认前景图，请重新选择图片。"); }
    const sx = bitmapWidth / bounds.width, sy = bitmapHeight / bounds.height;
    const { x, y, width, height } = foreground.frame;
    context.drawImage(overlay, (x - bounds.x) * sx, (y - bounds.y) * sy, width * sx, height * sy);
  }
  return canvas;
}

export async function renderPageSnapshot(surface: HTMLElement, frame: { width: number; height: number }, foreground?: PageForeground): Promise<Uint8Array> {
  const canvas = await rasterizePage(surface, frame, undefined, foreground);
  const png = await new Promise<Blob>((resolve, reject) => canvas.toBlob(
    blob => blob ? resolve(blob) : reject(new Error("画板快照编码失败。")), "image/png"));
  return new Uint8Array(await png.arrayBuffer());
}

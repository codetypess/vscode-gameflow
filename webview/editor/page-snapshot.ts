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

export async function waitForPageArtwork(surface: HTMLElement, signal?: AbortSignal) {
  const deadline = performance.now() + 18000;
  do {
    await new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
    signal?.throwIfAborted();
    if (!surface.isConnected) throw new Error("画板已关闭。");
    if (!surface.closest("[data-preview-assets-loading]") && !surface.matches("[data-preview-loading]") && !surface.querySelector('[data-resource-status="loading"]') &&
        Array.from(surface.querySelectorAll("img")).every(image => image.complete)) return;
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

export async function rasterizePage(surface: HTMLElement, frame: { width: number; height: number }, previewPixels?: number) {
  if (surface.parentElement?.hasAttribute("data-preview-blocked")) throw new Error("当前画板的资源预览尚不可用，可切换到原型资源后保存快照。");
  if (surface.querySelector('[data-resource-status="loading"]')) throw new Error("画板图片正在加载，请稍后再保存快照。");

  const width = Math.max(1, Math.round(frame.width)), height = Math.max(1, Math.round(frame.height));
  const content = previewPixels === undefined ? copyContent(surface, false) as HTMLElement : clonePreview(surface);
  if (surface.classList.contains("checkerboard")) content.style.background = "transparent";
  const markup = new XMLSerializer().serializeToString(content);
  const { width: bitmapWidth, height: bitmapHeight } = bitmapSize(frame, previewPixels);
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${bitmapWidth}" height="${bitmapHeight}" viewBox="0 0 ${width} ${height}" preserveAspectRatio="none"><foreignObject width="${width}" height="${height}">${markup}</foreignObject></svg>`;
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
  return canvas;
}

export async function renderPageSnapshot(surface: HTMLElement, frame: { width: number; height: number }): Promise<Uint8Array> {
  const canvas = await rasterizePage(surface, frame);
  const png = await new Promise<Blob>((resolve, reject) => canvas.toBlob(
    blob => blob ? resolve(blob) : reject(new Error("画板快照编码失败。")), "image/png"));
  return new Uint8Array(await png.arrayBuffer());
}

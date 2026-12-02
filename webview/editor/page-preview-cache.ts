import type { GameFlowPage } from "../../shared/model";
import { imageSlotRequest, nodeImageSlot, type ResourceMode } from "../../shared/image-slots";
import { pagePsdKey } from "../../shared/page-psd";
import { cellKey, type CellReference } from "../../shared/list-cell";
import type { PsdAsset } from "../../shared/psd-meta";
import type { HostToWebviewMessage } from "../../shared/protocol";
import { sliceGenerationStamp } from "../psd/slice-render";
import type { Resources } from "../runtime/resource-context";
import { isBrowserPreview, postHostMessage } from "../vscode-api";
import { bitmapSize, maxPreviewEdge } from "./page-snapshot";

export function previewPageInputs(page: GameFlowPage, resolveCell: (ref: CellReference) => GameFlowPage) {
  const bound = new Map<string, string>();
  const inputs: unknown[] = [];
  const visited = new Set<string>();
  let complete = true;
  function visit(item: GameFlowPage, local: boolean) {
    if (local && item.artPsd) bound.set(item.id, pagePsdKey(item.artPsd));
    const { frame, nodes, ...fields } = item;
    inputs.push([fields, frame.width, frame.height, nodes]);
    for (const node of nodes) {
      const ref = node.cellPrefab;
      if (!ref || visited.has(cellKey(ref))) continue;
      visited.add(cellKey(ref));
      try { visit(resolveCell(ref), "source" in ref && !ref.source); }
      catch { complete = false; }
    }
  }
  visit(page, true);
  return { bindings: Array.from(bound), inputs, complete };
}

function renderingEnvironment() {
  const body = getComputedStyle(document.body);
  return [document.querySelector<HTMLMetaElement>('meta[name="gameflow-extension-version"]')?.content,
    document.body.dataset.vscodeThemeId, navigator.language, ...["font-family", "font-size", "font-weight", "color",
      "--selection", "--vscode-inputValidation-errorForeground", "--vscode-editor-background", "--vscode-descriptionForeground"].map(name => body.getPropertyValue(name))];
}

async function hashInputs(parts: unknown[]) {
  const bytes = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(JSON.stringify(parts)));
  return Array.from(new Uint8Array(bytes), byte => byte.toString(16).padStart(2, "0")).join("");
}

export function statPreviewDigest(inputs: unknown[], stamps: string[], options: unknown[]) {
  return hashInputs(["psd-stat-v1", renderingEnvironment(), inputs, stamps, options]);
}

export async function previewDigest(page: GameFlowPage, mode: ResourceMode, outlines: boolean,
  resources: Resources, assets: Record<string, PsdAsset>, resolveCell: (ref: CellReference) => GameFlowPage) {
  const body = getComputedStyle(document.body);
  const theme = ["font-family", "font-size", "font-weight", "color", "--selection", "--vscode-inputValidation-errorForeground",
    "--vscode-editor-background", "--vscode-descriptionForeground"].map(name => body.getPropertyValue(name));
  const parts: unknown[] = ["whole-page-v1", document.querySelector<HTMLMetaElement>('meta[name="gameflow-extension-version"]')?.content,
    document.body.dataset.vscodeThemeId, theme, navigator.language, mode, bitmapSize(page.frame, maxPreviewEdge ** 2), outlines];
  const pages = [page], seen = new Set<string>();
  for (const current of pages) {
    const asset = assets[current.id];
    if (!asset && current.psdImportPreview && !current.nodes.some(node => node.psdPaint)) return;
    parts.push(current.id, current.frame.width, current.frame.height, current.background, current.nodes,
      current.psdImportPreview?.signature, asset && sliceGenerationStamp(asset));
    const scoped = resources.forPage?.(current) ?? resources;
    for (const node of current.nodes) {
      const request = imageSlotRequest(nodeImageSlot(node, mode), mode);
      const refs = request.kind === "resource" ? [request.ref] : node.sliceResource ? [node.sliceResource] : [];
      if (mode === "prefab" && node.type === "image" && node.image === undefined && !node.sliceResource && !node.imageData) {
        const fallback = imageSlotRequest({ builtin: "image/default" }, mode);
        if (fallback.kind === "resource") refs.push(fallback.ref);
      }
      if (mode !== "prototype") for (const ref of refs) {
        const entry = scoped.resolve(ref);
        if (entry.status !== "ready") return;
        parts.push(entry.description, entry.pixels instanceof HTMLImageElement ? entry.pixels.src : null);
      }
      if (!node.cellPrefab) continue;
      const key = cellKey(node.cellPrefab);
      if (seen.has(key)) continue;
      seen.add(key);
      try { pages.push(resolveCell(node.cellPrefab)); } catch { return; }
    }
  }
  const bytes = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(JSON.stringify(parts)));
  return Array.from(new Uint8Array(bytes), byte => byte.toString(16).padStart(2, "0")).join("");
}

function request(digest: string, generation: string, png?: string, checkerboard?: boolean) {
  const requestId = crypto.randomUUID();
  return new Promise<Extract<HostToWebviewMessage, {type: "pagePreviewCacheResult"}> | undefined>(resolve => {
    const finish = (value?: Extract<HostToWebviewMessage, {type: "pagePreviewCacheResult"}>) => { clearTimeout(timer); window.removeEventListener("message", listener); resolve(value); };
    const listener = ({ data }: MessageEvent<HostToWebviewMessage>) => {
      if (data?.type === "pagePreviewCacheResult" && data.requestId === requestId) finish(data);
    };
    const timer = window.setTimeout(finish, 2500);
    window.addEventListener("message", listener);
    postHostMessage({ type: "pagePreviewCache", digest, requestId, png, generation, checkerboard });
  });
}

export async function readPreview(digest: string, size: { width: number; height: number }, generation: string) {
  if (isBrowserPreview) return;
  const cached = await request(digest, generation);
  if (!cached?.png) return;
  try {
    const image = new Image();
    image.src = "data:image/png;base64," + cached.png;
    await image.decode();
    if (image.naturalWidth === size.width && image.naturalHeight === size.height) return { image, checkerboard: cached.checkerboard };
  } catch { return; }
}

export async function encodePreview(canvas: HTMLCanvasElement) {
  const blob = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, "image/png"));
  if (!blob) throw new Error("预览图编码失败。");
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = reject;
    reader.readAsDataURL(blob);
  });
}

export async function writePreview(digest: string, src: string, generation: string, checkerboard: boolean) {
  if (!isBrowserPreview) await request(digest, generation, src.slice("data:image/png;base64,".length), checkerboard);
}

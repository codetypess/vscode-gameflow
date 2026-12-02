import { DESIGN_SIZE_KEY, FOREGROUND_IMAGE_KEY, isDesignSize, isForegroundImage, type SettingsDirectoryKind, type WorkbenchSettings, type WorkbenchSettingsRequest, type WorkbenchSettingsResult } from "../shared/workbench-settings";
import { customImageMime, isCustomImagePath, listCustomImages, MAX_CUSTOM_IMAGE_BYTES, type CustomImageReader } from "../shared/custom-images";

export interface BrowserFile {
  getFile(): Promise<File>;
  createWritable(): Promise<{ write(bytes: Uint8Array): Promise<void>; close(): Promise<void>; abort(): Promise<void> }>;
}
export interface BrowserDirectory {
  name: string; keys(): AsyncIterableIterator<string>;
  getFileHandle(name: string, options?: { create: boolean }): Promise<BrowserFile>;
  getDirectoryHandle(name: string, options?: { create: boolean }): Promise<BrowserDirectory>;
  removeEntry(name: string): Promise<void>;
}
const directories: Partial<Record<SettingsDirectoryKind, BrowserDirectory>> = {};
export const browserDirectory = (kind: SettingsDirectoryKind) => directories[kind];
function browserDesignSize() {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(DESIGN_SIZE_KEY) ?? "null");
    if (isDesignSize(value)) return value;
  } catch { /* Use the default when storage is unavailable or invalid. */ }
}
function browserForegroundImage() {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(FOREGROUND_IMAGE_KEY) ?? "null");
    if (isForegroundImage(value)) return value;
  } catch { /* Keep the canvas usable when storage is unavailable or invalid. */ }
}
const snapshot = (): WorkbenchSettings => ({ designSize: browserDesignSize(), foregroundImage: browserForegroundImage(), resourceDirectory: directories.resources?.name, prefabDirectory: directories.prefabs?.name, customImageDirectory: directories.customImages?.name });
function imageReader(): CustomImageReader {
  const root = directories.customImages;
  if (!root) throw new Error("请先在设置中选择自定义图片目录。");
  const directory = async (path: string) => {
    let current = root;
    for (const part of path ? path.split("/") : []) current = await current.getDirectoryHandle(part);
    return current;
  };
  return {
    async list(path) {
      const folder = await directory(path), entries: Awaited<ReturnType<CustomImageReader["list"]>> = [];
      for await (const name of folder.keys()) {
        try { await folder.getDirectoryHandle(name); entries.push({ name, kind: "directory" }); }
        catch (error) { if (error instanceof DOMException && error.name === "TypeMismatchError") entries.push({ name, kind: "file" }); else throw error; }
      }
      return entries;
    },
    async read(path) {
      if (!isCustomImagePath(path)) throw new Error("自定义图片相对路径无效。");
      const parts = path.split("/"), name = parts.pop()!;
      const file = await (await (await directory(parts.join("/"))).getFileHandle(name)).getFile();
      if (!file.size || file.size > MAX_CUSTOM_IMAGE_BYTES) throw new Error("自定义图片为空或超过 5 MB。");
      return new Uint8Array(await file.arrayBuffer());
    }
  };
}
export async function browserSettings(request: WorkbenchSettingsRequest): Promise<WorkbenchSettingsResult> {
  let cancelled = false;
  try {
    let images: string[] | undefined, image: WorkbenchSettingsResult["image"];
    if (request.action === "reveal") throw new Error("浏览器预览不支持打开系统文件管理器，请在 VS Code 中使用此功能。");
    if (request.action === "clearPreviews") window.dispatchEvent(new MessageEvent("message", {data: {type: "previewCacheCleared", generation: crypto.randomUUID()}}));
    if (request.action === "clear") delete directories[request.directory];
    else if (request.action === "setDesignSize") localStorage.setItem(DESIGN_SIZE_KEY, JSON.stringify(request.designSize));
    else if (request.action === "setForegroundImage") {
      if (request.image) localStorage.setItem(FOREGROUND_IMAGE_KEY, JSON.stringify(request.image));
      else localStorage.removeItem(FOREGROUND_IMAGE_KEY);
    }
    else if (request.action === "choose") {
      const picker = (window as unknown as { showDirectoryPicker?: (options: { mode: "readwrite" | "read" }) => Promise<BrowserDirectory> }).showDirectoryPicker;
      if (!picker) throw new Error("当前浏览器不支持选择本地目录，请在 VS Code 中设置导出目录。");
      try { directories[request.directory] = await picker.call(window, { mode: request.directory === "customImages" ? "read" : "readwrite" }); }
      catch (error) { if (error instanceof DOMException && error.name === "AbortError") cancelled = true; else throw error; }
    }
    else if (request.action === "listCustomImages") images = await listCustomImages(imageReader());
    else if (request.action === "readCustomImage") {
      const bytes = await imageReader().read(request.path);
      let binary = "";
      for (let i = 0; i < bytes.length; i += 8192) binary += String.fromCharCode(...bytes.subarray(i, i + 8192));
      image = { path: request.path, dataUri: `data:${customImageMime(request.path)};base64,${btoa(binary)}` };
    }
    return { type: "workbenchSettingsResult", requestId: request.requestId, settings: snapshot(), cancelled, images, image };
  } catch (error) { return { type: "workbenchSettingsResult", requestId: request.requestId, settings: snapshot(), error: error instanceof Error ? error.message : String(error) }; }
}

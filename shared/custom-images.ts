import type { SliceResourceDescription } from "./slice-resources";

export const CUSTOM_IMAGE_DIRECTORY_KEY = "gameflow.customImageDirectory";
export const MAX_CUSTOM_IMAGE_BYTES = 5 * 1024 * 1024;
export const MAX_CUSTOM_IMAGE_SIZE = 4096;
export interface CustomImage { id: string; name: string; dataUri: string; width: number; height: number }
export const customImagePath = (image: CustomImage) => `custom/${image.id}.png`;
export const customImageFile = (path: string) => /\.(png|jpe?g|webp|gif)$/i.test(path);
export function isCustomImagePath(path: unknown): path is string {
  return typeof path === "string" && path.length > 0 && path.length <= 4096 && !/[\\:\x00-\x1f]/.test(path) &&
    path.split("/").every(part => !!part && part !== "." && part !== "..") && customImageFile(path);
}
export function customImageMime(path: string) {
  const suffix = path.split(".").pop()!.toLowerCase();
  return "image/" + (suffix === "jpg" ? "jpeg" : suffix);
}
export function isCustomImage(value: unknown): value is CustomImage {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const image = value as CustomImage;
  if (Object.keys(image).some(key => !["id", "name", "dataUri", "width", "height"].includes(key)) ||
    typeof image.id !== "string" || !/^[a-f0-9]{64}$/.test(image.id) || !isCustomImagePath(image.name) ||
    !Number.isInteger(image.width) || !Number.isInteger(image.height) || image.width < 1 || image.height < 1 ||
    image.width > MAX_CUSTOM_IMAGE_SIZE || image.height > MAX_CUSTOM_IMAGE_SIZE ||
    typeof image.dataUri !== "string" || image.dataUri.length > Math.ceil(MAX_CUSTOM_IMAGE_BYTES / 3) * 4 + 22 ||
    !/^data:image\/png;base64,[A-Za-z0-9+/]+={0,2}$/.test(image.dataUri)) return false;
  const base64 = image.dataUri.slice(22);
  const byteLength = base64.length / 4 * 3 - (base64.endsWith("==") ? 2 : base64.endsWith("=") ? 1 : 0);
  if (base64.length % 4 || byteLength < 33 || byteLength > MAX_CUSTOM_IMAGE_BYTES) return false;
  try {
    const header = atob(base64.slice(0, 44));
    const number = (offset: number) => [0, 1, 2, 3].reduce((n, i) => n * 256 + header.charCodeAt(offset + i), 0);
    return header.startsWith("\x89PNG\r\n\x1a\n") && number(8) === 13 && header.slice(12, 16) === "IHDR" && number(16) === image.width && number(20) === image.height;
  } catch { return false; }
}
export function customImageDescription(image: CustomImage): SliceResourceDescription {
  return { path: customImagePath(image), width: image.width, height: image.height, nineGrid: null,
    source: { documentId: "gameflow-custom", psdName: "custom.psd", sourceHash: image.id },
    layerId: image.id, layerName: image.id, shared: true };
}

export interface CustomImageReader {
  list(path: string): Promise<{ name: string; kind: "file" | "directory" | "skip" }[]>;
  read(path: string): Promise<Uint8Array>;
}
export async function listCustomImages(reader: CustomImageReader): Promise<string[]> {
  const images: string[] = [], pending = [{ path: "", depth: 0 }];
  let directories = 0;
  while (pending.length) {
    const { path, depth } = pending.shift()!;
    if (++directories > 512 || depth > 16) throw new Error("自定义图片目录过大，请选择较小的目录（最多 512 个目录、16 层）。");
    for (const entry of await reader.list(path)) {
      if (!entry.name || /[\/\\:\x00-\x1f]/.test(entry.name) || entry.name === "." || entry.name === "..") continue;
      const child = path ? path + "/" + entry.name : entry.name;
      if (entry.kind === "directory") pending.push({ path: child, depth: depth + 1 });
      else if (entry.kind === "file" && isCustomImagePath(child)) {
        images.push(child);
        if (images.length > 5000) throw new Error("自定义图片超过 5000 张，请选择较小的目录。");
      }
    }
  }
  return images.sort((a, b) => a.localeCompare(b, "zh-CN"));
}

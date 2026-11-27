import builtinImages from "./builtin-images.json";
import type { NineGrid } from "./psd-meta";

export interface BuiltinImage { id: string; name: string; category: string; width: number; height: number; nineGrid: NineGrid | null; dataUri: string }
export const BUILTIN_IMAGES = builtinImages as BuiltinImage[];
export const builtinImage = (id: string) => BUILTIN_IMAGES.find(image => image.id === id);
function imagePath(id: string, prefix: string) {
  const slash = id.lastIndexOf("/") + 1;
  return "builtin/" + id.slice(0, slash) + prefix + id.slice(slash).replace(/-/g, "_") + ".png";
}
export const builtinPath = (id: string) => imagePath(id, "_builtin_");
const alternatePaths = new Map<string, string>();
for (const { id } of BUILTIN_IMAGES) {
  const current = builtinPath(id), previous = imagePath(id, "");
  alternatePaths.set(current, previous);
  alternatePaths.set(previous, current);
}
export const alternateBuiltinPath = (path: string) => alternatePaths.get(path);
export const BUILTIN_SOURCE = { documentId: "gameflow-builtin", psdName: "builtin.psd", sourceHash: "0".repeat(64) };

export const legacyDefaultPath = (path: string) => /^builtin\/image\/default_\d+(?:p\d+)?x\d+(?:p\d+)?\.png$/.test(path);

export function builtinResource(path: string, record: { source: typeof BUILTIN_SOURCE; layerId: string; nineGrid: NineGrid | null }) {
  if (record.source.documentId !== BUILTIN_SOURCE.documentId || record.source.psdName !== BUILTIN_SOURCE.psdName ||
      record.source.sourceHash !== BUILTIN_SOURCE.sourceHash) return;
  const current = builtinPath(record.layerId);
  if (path === current || alternateBuiltinPath(path) === current ||
      (record.layerId === "image/default" && record.nineGrid === null && legacyDefaultPath(path))) {
    return builtinImage(record.layerId);
  }
}

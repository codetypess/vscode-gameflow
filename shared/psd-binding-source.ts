export const PSD_REFERENCED_PROTOTYPES = "引用原型";

export function splitPsdBindingSource(source: string): { file: string; layerPath?: string } {
  const separator = source.indexOf("#");
  return separator < 0 ? { file: source } : { file: source.slice(0, separator), layerPath: source.slice(separator + 1) };
}

export function isPsdLayerPath(path: string) {
  return path.length <= 4096 && path.split("/").every(part =>
    part !== "." && part !== ".." && /^(?:[^/#%~\x00-\x1f]|%[\da-f]{2})+(?:~[1-9]\d*)?$/i.test(part));
}

export function psdLayerPathSegment(name: string) {
  if (name === "." || name === "..") return name.replaceAll(".", "%2E");
  return name.replace(/[%#/~\x00-\x1f]/g, char => "%" + char.charCodeAt(0).toString(16).padStart(2, "0").toUpperCase());
}

export function nextPsdLayerPath(name: string, counts: Map<string, number>, parent = "") {
  name ||= "未命名";
  const count = (counts.get(name) ?? 0) + 1;
  counts.set(name, count);
  const segment = psdLayerPathSegment(name) + (count > 1 ? "~" + count : "");
  return parent ? parent + "/" + segment : segment;
}

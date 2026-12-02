import { pagePsdFileName } from "./page-psd";
import { validPsdFilename } from "./page-psd-protocol";
import { makeSidecar, sidecarName, type PsdAsset } from "./psd-meta";

export function availablePsdImportName(source: string, entries: Iterable<string>) {
  const occupied = new Set(Array.from(entries, name => name.toLowerCase()));
  const stem = Array.from(source.slice(0, -4)).slice(0, 140).join("");
  const normalized = validPsdFilename(source) && !source.includes("#") ? source : pagePsdFileName(stem);
  const ext = normalized.slice(-4);
  for (let index = 1; ; index++) {
    const name = index === 1 ? normalized : `${normalized.slice(0, -4).slice(0, 140)}-${index}${ext}`;
    if (!occupied.has(name.toLowerCase()) && !occupied.has(sidecarName(name).toLowerCase())) return name;
  }
}

export function psdImportSidecar(asset: PsdAsset, name: string) {
  const config = new TextEncoder().encode(JSON.stringify(makeSidecar({ ...asset, name }), null, 2) + "\n");
  if (config.length > 1024 * 1024) throw new Error("PSD 配置超过 1 MB。");
  return config;
}

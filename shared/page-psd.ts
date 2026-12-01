import type { GameFlowPage, PagePsdBinding } from "./model";
import type { PsdAsset } from "./psd-meta";
import { bindPrototypePsd } from "./psd-prototype";
import { prefabFileName } from "./prefab-export";
import { mapOwnedCanvasNodes } from "./canvas-instance-data";
import { IMAGE_SLOT_FIELDS, isImageSlot, type ImageSlot } from "./image-slots";
export const pagePsdKey = (binding?: PagePsdBinding) => binding ? JSON.stringify([binding.source, binding.documentId]) : "";
export function pageImageFileName(name: string, format: "psd" | "png") {
  const stem = name.toLowerCase().endsWith("." + format) ? name.slice(0, -4) : name;
  return prefabFileName({ name: stem.replace(/\.\.+/g, "_") }).replace(/[ .]*\.lh$/, "." + format);
}
export const pagePsdFileName = (name: string) => pageImageFileName(name.replaceAll("#", "_"), "psd");
export function bindPagePsd(page: GameFlowPage, documentId: string, source: string, asset: PsdAsset): GameFlowPage {
  return { ...bindPrototypePsd(page, documentId, asset), artPsd: { source, documentId: asset.documentId } };
}

function prototypeSlot(slot: ImageSlot): ImageSlot | null {
  if (slot.custom) return { custom: slot.custom };
  if (slot.builtin) return { builtin: slot.builtin };
  return null;
}

export function unbindPagePsd(page: GameFlowPage): GameFlowPage {
  if (!page.artPsd) return page;
  const { artPsd, psdSync, ...unbound } = page;
  const nodes = mapOwnedCanvasNodes(page.nodes, node => {
    const next = { ...node };
    for (const field of IMAGE_SLOT_FIELDS) {
      const slot = node[field];
      if (slot?.art?.source?.documentId !== artPsd.documentId) continue;
      next[field] = prototypeSlot(slot);
      // An absent image slot exposes the original embedded image or legacy slice.
      if (field === "image" && !next.image && (node.imageData || node.sliceResource)) delete next.image;
    }
    if (next.instanceEdits) {
      const overrides = next.instanceEdits.overrides.flatMap(patch => {
        const set = { ...patch.set };
        for (const field of IMAGE_SLOT_FIELDS) {
          const slot = set[field];
          if (!isImageSlot(slot) || slot?.art?.source?.documentId !== artPsd.documentId) continue;
          const remaining = prototypeSlot(slot);
          if (remaining) set[field] = remaining;
          else delete set[field];
        }
        return Object.keys(set).length || patch.unset.length ? [{ ...patch, set }] : [];
      });
      next.instanceEdits = { ...next.instanceEdits, overrides };
    }
    return next;
  });
  return { ...unbound, nodes };
}

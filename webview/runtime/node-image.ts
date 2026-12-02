import { imageSlotRequest, nodeImageSlot, type SlotRequest } from "../../shared/image-slots";
import type { GameFlowNode } from "../../shared/model";
import type { Resources } from "./resource-context";

/** `art` is the merged editor preview; `prototype` remains the pure PSD-generation source. */
export function nodeImageSource(node: GameFlowNode, resources: Pick<Resources, "mode" | "resolve">) {
  const mode = resources.mode ?? "art";
  let request: SlotRequest = imageSlotRequest(nodeImageSlot(node, mode), mode);
  if (node.type === "image" && node.image === undefined && node.sliceResource && mode !== "prototype") {
    request = { kind: "resource", ref: node.sliceResource };
  }
  const candidate = request.kind === "resource" ? resources.resolve(request.ref) : undefined;
  const fallback = mode === "art" && candidate && candidate.status !== "ready";
  if (fallback) request = imageSlotRequest(nodeImageSlot(node, "prototype"), "prototype");
  const resource = fallback ? undefined : candidate;
  return { request, resource, usesArt: mode === "art" && resource?.status === "ready",
    pending: !!fallback && candidate.status === "loading", failed: !!fallback && candidate.status === "error" };
}

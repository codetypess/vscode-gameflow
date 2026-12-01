import type { CanvasSources } from "./canvas-references";
import type { GameFlowDocument, GameFlowPage } from "./model";
import type { Change, Comparison, Decision, Side, SyncNode } from "./page-sync";
import type { ComponentPsdOutput } from "./page-psd-protocol";
import type { PsdSidecar } from "./psd-meta";
import type { SliceExportBatch } from "./psd-export";
import type { PrefabImage } from "./prefab-export";

export interface ArtifactPsd { name: string; bytes: string; config: PsdSidecar; linkedId?: string }
export interface ArtifactJob {
  action: "generate" | "bind" | "import" | "snapshot" | "slices" | "images" | "sync";
  source?: string;
  document?: GameFlowDocument;
  sources?: CanvasSources;
  pageId?: string;
  psd?: ArtifactPsd;
  componentFiles?: Record<string, ArtifactPsd>;
  direction?: Side;
  choices?: Record<string, Decision>;
  pairs?: Record<string,string>;
  apply?: boolean;
}
export interface ArtifactResult {
  bytes?: string;
  page?: GameFlowPage;
  changes?: Change[];
  batch?: SliceExportBatch;
  images?: Record<string, {image:PrefabImage} | {error:string}>;
  components?: ComponentPsdOutput[];
  omitted?: number;
  approximate?: boolean;
}
export function syncChoices(changes: Change[], choices: Record<string, Decision> = {}, direction?: Side) {
  const decisions: Record<string, Decision> = {};
  for (const key of Object.keys(choices)) if (!changes.some(c => c.key === key)) throw new Error("差异已变化或不存在 " + key);
  for (const change of changes) {
    const fixed = change.representation === "psd-component-source" ? undefined : direction;
    const choice = fixed || choices[change.key] || change.suggested;
    if (!choice || !["proto","psd","skip"].includes(choice)) throw new Error("需要为此差异指定决策 " + change.key);
    decisions[change.key] = change.replacement && choice !== change.replacement ? "skip" : choice;
  }
  return decisions;
}

export function describeChanges(comparison: Comparison) {
  function value(tree: SyncNode[], change: Change) {
    const node = tree.find(n=>n.id===change.id);
    if (!node) return null;
    if (change.field==="property") return node.properties?.[change.property!] ?? null;
    if (change.field==="order") return tree.filter(n=>n.parent===node.parent).indexOf(node);
    if (change.field==="exist") return {name:node.name,type:node.type,parent:node.parent,layer:node.layer};
    return node[change.field] ?? null;
  }
  return comparison.changes.map(change=>({...change,previous:value(comparison.base?.nodes ?? [],change),
    prototype:value(comparison.proto,change),external:value(comparison.psd,change)}));
}

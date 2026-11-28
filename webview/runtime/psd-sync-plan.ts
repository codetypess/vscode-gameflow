import { comparePagePsd, plannedTrees, coordinatedBase, currentSyncBase, prototypeTree, psdTree, psdTreeWithFontSizes, applyPrototypeTree, type Decision, type Side, type SyncNode, type Comparison, type PsdVisualUpdate } from "../../shared/page-sync";
import { missingComponentLayers } from "../../shared/psd-component-layers";
import { psdComponentSource, type PsdAsset } from "../../shared/psd-meta";
import { psdVisualUpdates } from "../../shared/psd-visual-updates";
import { psdTask } from "../psd/io";
import type { SyncSession } from "../editor/page-sync-dialog";
import type { loadComponentPsds } from "./component-psd";

type Components = Awaited<ReturnType<typeof loadComponentPsds>>;
export function comparePsdSession(session: SyncSession, asset: PsdAsset, ids: Map<string,string>, pairs: Map<string,string>, componentPsds?: Components) {
  const {page, document:doc, components, source:fixedSource} = session;
  const art=psdTree(doc.documentId,page,asset,layer=>{
    const key=layer.metadata.layerId;if(!ids.has(key))ids.set(key,session.makeId());return ids.get(key)!;
  },pairs,false,components);
  const proto = prototypeTree(page, components), base = currentSyncBase(doc.documentId, page, asset);
  const comparison = comparePagePsd(page, proto, art, asset, base, fixedSource);
  if (fixedSource !== "psd") for (const [id, representation] of psdVisualUpdates(doc,page,asset,art,session.sources)) {
    comparison.changes.push({ id, key: id + "/" + representation, representation, field: "exist", kind: "edit",
      replacement: "proto", members: [id], suggested: "proto" });
  }
  if (fixedSource !== "psd") for (const node of comparison.proto) {
    if (!components.has(node.id)) continue;
    const matched = art.find(item => item.id === node.id);
    const layer = matched && asset.layers.find(layer => layer.metadata.layerId === matched.layer);
    if (layer?.group)
      comparison.changes.push({ id: node.id, key: node.id + "/smart-object", field: "exist", kind: "edit",
        replacement: "proto", representation: "psd-smart-object", members: [node.id], suggested: "proto" });
    const contents = layer?.smartObject?.contents;
    const incoming = componentPsds?.results.get(node.id)?.source;
    const previous = psdComponentSource(layer?.metadata.componentSource);
    const embeddedHash = layer?.smartObject?.hash;
    if (incoming && embeddedHash) {
      const origin = incoming.origin;
      const firstLink = !previous || previous.documentId !== origin.documentId || previous.pageId !== origin.pageId || previous.psdId !== origin.psdId;
      const conflict = embeddedHash !== origin.sourceHash && (firstLink || embeddedHash !== previous.embeddedHash);
      if (firstLink || previous.sourceHash !== origin.sourceHash) comparison.changes.push({
        id: node.id, key: node.id + "/component-source", field: "exist", kind: "edit",
        representation: "psd-component-source", members: [node.id],
        componentSource: { name: incoming.name, conflict, firstLink }, suggested: conflict ? undefined : "proto",
      });
    } else if (!session.componentTargets.get(node.id)?.page.artPsd && !previous && layer?.metadata.componentSmartObject === true && contents) {
      const addedLayers = missingComponentLayers(page, node.id, contents);
      if (addedLayers.length) comparison.changes.push({ id: node.id, key: node.id + "/component-layers", field: "exist", kind: "edit",
        replacement: "proto", representation: "psd-component-layers", members: [node.id], addedLayers, suggested: "proto" });
    }
  }
  return comparison;
}

export function planPsdSync(session: SyncSession, asset: PsdAsset, c: Comparison, decisions: Record<string,Decision>, componentPsds?: Components) {
  const {page, document:doc, components, source:fixedSource} = session;
  const trees=plannedTrees(c,decisions,fixedSource);
  const visualUpdates = new Map<string,PsdVisualUpdate>();
  for (const { id, key, representation } of c.changes) {
    if ((representation === "psd-list-cells" || representation === "psd-default-image") && decisions[key] === "proto" &&
        trees.psd.some(node => node.id === id)) visualUpdates.set(id, representation);
  }
  const blocked = trees.psd.find(node => !c.psd.some(current => current.id === node.id) && componentPsds?.errors.has(node.id));
  if (blocked) throw new Error(componentPsds?.errors.get(blocked.id));
  const proto=fixedSource==="proto" ? page : applyPrototypeTree(page,trees.proto,components,"psd");
  const sourceUpdates = new Map<string, Side>();
  for (const change of c.changes) {
    const decision = decisions[change.key];
    if (change.representation === "psd-component-source" && (decision === "proto" || decision === "psd") &&
      trees.psd.some(node => node.id === change.id)) sourceUpdates.set(change.id, decision);
  }
  const push=sourceUpdates.size > 0 || c.changes.some(ch=>ch.representation !== "psd-component-source" && decisions[ch.key]==="proto");
  const conversions = new Set(c.changes.filter(change => change.representation === "psd-smart-object" && decisions[change.key] === "proto").map(change => change.id));
  const componentUpdates = new Set(c.changes.filter(change => change.representation === "psd-component-layers" &&
    decisions[change.key] === "proto" && trees.psd.some(node => node.id === change.id)).map(change => change.id));
  const base=coordinatedBase(doc.documentId,page.id,asset!.documentId,c,trees);
  const signature=(nodes:SyncNode[])=>JSON.stringify(nodes.map(n=>[n.id,n.parent,n.name,n.type,n.text,n.psdTextSource??n.layer,n.properties?.["style.fontSize"],n.undecided]));
  const baselineChanged=!c.base || signature(c.base.nodes)!==signature(base.nodes);
  return {trees,proto,push,base,baselineChanged,conversions,componentUpdates,sourceUpdates,visualUpdates};
}

export async function verifyPsdSyncCopy(session: SyncSession, asset: PsdAsset, original: Uint8Array, c: Comparison, plan: ReturnType<typeof planPsdSync>, componentPsds?: Components) {
  const {page, document:doc, components} = session;
  const trees = plan.trees;
  const {writeSyncCopy}=await import("./sync-psd-copy");
  const expectedPage=applyPrototypeTree(page,trees.psd,components);
  const sources = new Map(Array.from(componentPsds?.results ?? [], ([id, item]) => [id, item.source] as const));
  const bytes=await writeSyncCopy(doc,expectedPage,asset,original,c.psd,trees.psd,components,plan.conversions,plan.componentUpdates,sources,plan.sourceUpdates,session.sources,plan.visualUpdates);
  const output=await psdTask<PsdAsset>("read",new Uint8Array(bytes).buffer,asset.name);
  const mappings=new Map(trees.psd.flatMap(n=>n.layer?[[n.layer,n.id] as const]:[]));
  const verified=psdTree(doc.documentId,expectedPage,output,()=>{throw new Error("副本出现未预期的控件。");},mappings,false,components);
  const content=(nodes:SyncNode[])=>nodes.map(n=>[n.id,n.parent,n.type,n.name,n.text,nodes.filter(s=>s.parent===n.parent).findIndex(s=>s.id===n.id)]).sort((a,b)=>String(a[0]).localeCompare(String(b[0])));
  if(JSON.stringify(content(verified))!==JSON.stringify(content(trees.psd)))throw new Error("同步副本的文字、层级或顺序与计划不符。");
  for (const id of plan.componentUpdates ?? []) {
    const layerId = verified.find(node => node.id === id)?.layer;
    const contents = output.layers.find(layer => layer.metadata.layerId === layerId)?.smartObject?.contents;
    if (!contents || missingComponentLayers(expectedPage, id, contents).length)
      throw new Error("智能对象内的图层与同步计划不符。");
  }
  for (const [id, choice] of plan.sourceUpdates ?? []) {
    const layerId = verified.find(node => node.id === id)?.layer;
    const layer = output.layers.find(layer => layer.metadata.layerId === layerId);
    const sourceHash = sources.get(id)?.origin.sourceHash;
    const expectedHash = choice === "proto" ? sourceHash : asset.layers.find(layer => layer.metadata.layerId === layerId)?.smartObject?.hash;
    if (!expectedHash || layer?.smartObject?.hash !== expectedHash ||
      psdComponentSource(layer.metadata.componentSource)?.sourceHash !== sourceHash)
      throw new Error("智能对象的内嵌 PSD 与同步计划不符。");
  }
  return {asset:output, bytes, nodes:psdTreeWithFontSizes(expectedPage, verified, output)};
}

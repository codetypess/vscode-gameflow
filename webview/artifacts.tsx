import { createRoot } from "react-dom/client";
import { flushSync } from "react-dom";
import { describeChanges, syncChoices, type ArtifactJob, type ArtifactResult } from "../shared/artifact-job";
import { composeCanvasPage, editCanvasPage } from "../shared/canvas-instances";
import { allocateElementId, reserveDocumentElementIds } from "../shared/element-id";
import { resolveCellPage } from "../shared/list-cell";
import { coordinatedBase, comparePagePsd, prototypeTree, psdTree, psdComponentInstances } from "../shared/page-sync";
import { bindPagePsd, pagePsdFileName, pagePsdKey } from "../shared/page-psd";
import { applySidecar } from "../shared/psd-meta";
import { resolvePageLayout } from "../shared/ui-layout";
import { ListCells } from "./editor/list-cell-context";
import { ImportedPageSurface } from "./editor/imported-page-surface";
import { NodeView, orderedNodes } from "./editor/node-view";
import { PaintedNodes } from "./editor/psd-paint";
import { renderPageSnapshot } from "./editor/page-snapshot";
import { openPsd, importPsdPrototype } from "./psd/io";
import { importedNodes } from "./psd/import-signature";
import { connectPhotoCraft } from "./psd/photocraft";
import { generateSliceProducts, renderSliceExportBatch } from "./psd/slice-render";
import { builtinResource } from "../shared/builtin-image";
import { componentPsdTargets, loadComponentPsds, prepareComponentPsdGeneration, type ComponentPsdTarget } from "./runtime/component-psd";
import { encodePsd } from "./runtime/page-psd";
import { generatePrototypePsd } from "./runtime/prototype-psd";
import { comparePsdSession, planPsdSync, verifyPsdSyncCopy } from "./runtime/psd-sync-plan";
import { SliceResourcesProvider, type Resources } from "./runtime/resource-context";
import "./style.css";

const decode = (value: string) => Uint8Array.from(atob(value), c => c.charCodeAt(0));
async function run(job: ArtifactJob): Promise<ArtifactResult> {
  const input = job.psd, sources = job.sources ?? {};
  const file = input && new File([decode(input.bytes)], input.name);
  if (file) connectPhotoCraft(async request => {
    const response = await fetch("photocraft", {method:"POST", body:JSON.stringify({key:request.keys[0]})});
    window.dispatchEvent(new MessageEvent("message", {data:{type:"psdRenderSliceResult",requestId:request.requestId,...await response.json()}}));
  });
  const asset = file && job.action !== "import" ? applySidecar((await openPsd(file)).asset,input!.config) : undefined;
  if (job.action === "slices") return {batch:await renderSliceExportBatch(asset!)};
  if (job.action === "images") {
    const images: NonNullable<ArtifactResult["images"]> = {};
    const layers = new Map(asset!.layers.map(layer=>[layer.key,layer.metadata.layerId]));
    for (const [key,product] of await generateSliceProducts(asset!)) {
      const id = layers.get(key)!;
      if (product.status !== "ready") { images[id]={error:product.status==="error"?product.error:"切图尚未就绪。"}; continue; }
      const {description} = product;
      const png = builtinResource(description.path,description)?.dataUri ?? product.pixels.toDataURL("image/png");
      images[id]={image:{description,path:description.path,base64:png.split(",")[1]}};
    }
    return {images};
  }
  const doc = job.document!;
  const reserved = new Set<string>();
  reserveDocumentElementIds(doc,reserved);
  const makeId = () => allocateElementId(reserved);
  if (job.action === "import") {
    const { width,height,layers,omitted,approximate,signature,composite } = await importPsdPrototype(file!);
    const x = doc.pages.reduce((right,p) => Math.max(right,p.frame.x+p.frame.width+80),0);
    return {omitted,approximate,page:{id:makeId(),name:file!.name.slice(0,-4).trim() || "PSD 原型",kind:"screen",rootType:"UIStack",
      frame:{x:Math.ceil(x),y:0,width,height},nodes:importedNodes(layers,layers.map(makeId)),
      ...(signature && composite && {psdImportPreview:{signature,image:composite,filename:file!.name}})}};
  }
  const canonical = doc.pages.find(p=>p.id===job.pageId)!;
  const composition = composeCanvasPage(doc,canonical,sources);
  if (composition.errors.size) throw new Error([...composition.errors.values()].join("；"));
  const {page} = composition;
  if (job.action === "bind") {
    bindPagePsd(page,doc.documentId,job.source!,asset!);
    const bound = bindPagePsd(canonical,doc.documentId,job.source!,asset!);
    if (pagePsdKey(bound.artPsd) !== pagePsdKey(canonical.artPsd)) delete bound.psdSync;
    return {page:bound};
  }
  if (job.action === "snapshot") {
    const surface = document.getElementById("surface")!;
    Object.assign(surface.style,{position:"relative",width:page.frame.width+"px",height:page.frame.height+"px"});
    const root = createRoot(surface);
    const geometry = resolvePageLayout(page);
    const resources: Resources = {mode:"prototype",entries:new Map(),sizes:new Map(),refresh(){},resolve:ref=>({status:"error",error:ref.path})};
    flushSync(()=>root.render(<ListCells.Provider value={{resolve(ref){if ("uuid" in ref) throw new Error("列表项模板不可用 " + ref.uuid); return resolveCellPage(doc,sources,ref).page;}}}>
      <SliceResourcesProvider value={resources}><ImportedPageSurface page={page} mode="prototype">
        <PaintedNodes nodes={orderedNodes(page)} usesArt={false} draw={node=><NodeView key={node.id} node={node} page={page} geometry={geometry.nodes.get(node.id)}/>}/>
      </ImportedPageSurface></SliceResourcesProvider></ListCells.Provider>));
    const nextFrame = () => new Promise<void>(resolve=>requestAnimationFrame(()=>resolve()));
    const deadline = Date.now()+15000;
    do { await nextFrame(); } while(surface.querySelector('[data-resource-status="loading"]') && Date.now()<deadline);
    await document.fonts.ready;
    await Promise.all([...surface.querySelectorAll("img")].map(img=>img.decode()));
    await nextFrame();
    return {bytes:encodePsd(await renderPageSnapshot(surface.querySelector(".page-surface")!,page.frame))};
  }
  const components = psdComponentInstances(composition);
  const read = async (target: ComponentPsdTarget) => {
    const binding = target.page.artPsd;
    const input = job.componentFiles?.[JSON.stringify([target.canvas,target.pageId])];
    if (!input || !binding) return;
    const sourceHash = input.config.source.sha256;
    const owner = {canvas:target.canvas,pageId:target.pageId,documentId:target.documentId};
    return {check:{...owner,binding,hash:sourceHash},source:{name:input.name,embeddedName:pagePsdFileName(target.page.name),bytes:decode(input.bytes),linkedId:input.linkedId,
      prototypeName:target.page.name,
      origin:{documentId:target.documentId,pageId:target.pageId,psdId:binding.documentId,sourceHash,embeddedHash:sourceHash}}};
  };
  if (job.action === "generate") {
    const companions = await prepareComponentPsdGeneration(doc,sources,composition,read);
    const bytes = await generatePrototypePsd(doc,page,components,
      {previous:asset?.layers.map(l=>l.metadata),sources,nodeInfo:composition.info},companions.psds);
    const output = (await openPsd(new File([new Uint8Array(bytes)],pagePsdFileName(page.name)))).asset;
    const comparison = comparePagePsd(page,prototypeTree(page,components),psdTree(doc.documentId,page,output,makeId,undefined,false,components),output);
    return {bytes:encodePsd(bytes),components:companions.outputs,page:{...bindPagePsd(canonical,doc.documentId,job.source!,output),
      psdSync:coordinatedBase(doc.documentId,page.id,output.documentId,comparison,comparison)}};
  }
  const targets = componentPsdTargets(doc,sources,composition);
  const existing = await loadComponentPsds(job.direction === "psd" ? new Map() : targets,read);
  // A review and its subsequent apply must use the same IDs for unmatched external layers.
  let serial = 0;
  const reviewId = () => allocateElementId(reserved,()=> (++serial).toString(36).padStart(8,"0"));
  const session = {document:doc,page,components,componentTargets:targets,sources,makeId:reviewId,source:job.direction};
  const pairs = new Map(Object.entries(job.pairs ?? {}));
  for (const [layer,node] of pairs) if (!asset!.layers.some(l=>l.metadata.layerId===layer) || !page.nodes.some(n=>n.id===node)) {
    throw new Error("PSD 配对中的图层或节点不存在 " + layer + " / " + node);
  }
  const comparison = comparePsdSession(session,asset!,new Map(),pairs,existing);
  const changes = describeChanges(comparison);
  if (!job.apply) return {changes};
  const plan = planPsdSync(session,asset!,comparison,syncChoices(changes,job.choices,job.direction),existing);
  const copy = plan.push ? await verifyPsdSyncCopy(session,asset!,decode(input!.bytes),comparison,plan,existing) : undefined;
  const base = copy ? coordinatedBase(doc.documentId,page.id,copy.asset.documentId,comparison,{proto:plan.trees.proto,psd:copy.nodes}) : plan.base;
  const edited = editCanvasPage(doc,page.id,sources,()=>({...plan.proto,psdSync:base}));
  return {changes,page:edited.pages.find(p=>p.id===page.id),bytes:copy && encodePsd(copy.bytes)};
}
(async()=>{
  try {
    const result = await run(await (await fetch("input")).json());
    await fetch("result",{method:"POST",body:JSON.stringify(result)});
  } catch (error) {
    await fetch("result",{method:"POST",body:JSON.stringify({error:error instanceof Error ? error.message : String(error)})});
  }
})();

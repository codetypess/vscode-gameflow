import * as path from "node:path";
import { parsePsdBinary, patchPsdMetadata } from "../../shared/psd-binary";
import { applyBoundPsdSidecar, applySidecar, identityProblems, makeSidecar, newLayerIdentity, sidecarName, type PsdAsset } from "../../shared/psd-meta";
import { createPsdStructure } from "../../shared/psd-structure";
import { exportSlicesToDirectory } from "../../shared/psd-export-directory";
import { pagePsdFileName } from "../../shared/page-psd";
import { composeCanvasPage } from "../../shared/canvas-instances";
import { loadCanvasSources, type CanvasSources } from "../../shared/canvas-references";
import { psdComponentInstances } from "../../shared/page-sync";
import { isPagePsdSource, parseGameFlowDocument, serializeGameFlowDocument, type GameFlowDocument, type GameFlowPage } from "../../shared/model";
import type { ArtifactPsd } from "../../shared/artifact-job";
import { type Args } from "./arguments";
import { type Canvas, outputPath, syncOptions } from "./canvas";
import { ArtifactFiles, codec } from "./files";
import { render } from "./renderer";

async function open(files: ArtifactFiles, file: string, expected?: string) {
  file = outputPath(file,".psd");
  const bytes = await files.required(file);
  if (bytes.length > 32*1024*1024) throw new Error("PSD 超过 32 MB " + file);
  let asset = createPsdStructure(parsePsdBinary(bytes),path.basename(file),await codec.hash(bytes));
  const config = await files.read(sidecarName(file));
  if (config) {
    const raw = JSON.parse(config.toString("utf8"));
    asset = expected ? applyBoundPsdSidecar(asset,raw,expected) : applySidecar(asset,raw);
  }
  if (expected && expected !== asset.documentId) throw new Error("PSD 与绑定的身份不符 " + file);
  return {file,asset,bytes};
}
type Opened = Awaited<ReturnType<typeof open>>;
const payload = ({asset,bytes}: Opened): ArtifactPsd => ({name:asset.name,bytes:bytes.toString("base64"),config:makeSidecar(asset)});
export async function boundImages(files: ArtifactFiles, file: string, id: string) {
  const psd = await open(files,file,id);
  return (await render({action:"images",psd:payload(psd)})).images!;
}
async function configure(files: ArtifactFiles, asset: PsdAsset, settings?: string) {
  if (!settings) return asset;
  const raw = JSON.parse((await files.required(settings)).toString("utf8"));
  return applySidecar(asset,raw);
}
export async function sliceOperation(files: ArtifactFiles,args: Args) {
  const opened = await open(files,args.get("psd"));
  let asset = await configure(files,opened.asset,args.value("settings"));
  if (args.has("new-layer")) {
    for (const key of args.get("new-layer").split(",")) {
      if (!/^\d+$/.test(key) || !asset.layers.some(l=>l.key===Number(key))) throw new Error("找不到图层 sourceKey " + key);
      asset = newLayerIdentity(asset,Number(key));
    }
  }
  if (args.command==="psd-inspect" && identityProblems(asset).length) {
    return {duplicates:identityProblems(asset),layers:asset.layers.map(l=>({sourceKey:l.key,name:l.name,id:l.metadata.layerId}))};
  }
  const config = makeSidecar(asset);
  switch (args.command) {
    case "psd-inspect": return {config};
    case "psd-config": {
      const file = outputPath(args.value("out") ?? sidecarName(opened.file),".meta.json");
      await files.put(file,JSON.stringify(config,null,2)+"\n"); return {config:file};
    }
    case "psd-embed": {
      const target = outputPath(args.get("out"),".psd");
      if (path.relative(target,opened.file)==="") throw new Error("带配置的 PSD 副本需要单独路径。");
      const bytes = patchPsdMetadata(opened.bytes,new Map(config.layers.map(l=>[l.sourceKey,l.metadata])));
      await files.put(target,bytes,args.has("force")); return {psd:target};
    }
    case "psd-slices": {
      const {batch} = await render({action:"slices",psd:payload({...opened,asset})});
      const count = await exportSlicesToDirectory(files.directory(args.get("resources")),batch!,codec);
      return {count,resources:path.resolve(args.get("resources"))};
    }
  }
}
async function bind(owner: string,doc: GameFlowDocument,pageId: string,psd: Opened,sources: CanvasSources) {
  const source = path.relative(path.dirname(owner),psd.file).split(path.sep).join("/");
  if (!isPagePsdSource(source)) throw new Error("画布和 PSD 需要可保存的相对路径。");
  const result = await render({action:"bind",document:doc,sources,pageId,source,psd:payload(psd)});
  return result.page!;
}
async function componentInputs(files: ArtifactFiles,canvas: Canvas,page: GameFlowPage) {
  const inputs: Record<string,ArtifactPsd> = {};
  const seen = new Set<string>();
  async function visit(current: GameFlowPage, containing: string) {
    const composed = composeCanvasPage(canvas.doc,current,canvas.sources,containing);
    if (composed.errors.size) throw new Error([...composed.errors.values()].join("；"));
    for (const id of psdComponentInstances(composed).keys()) {
      const info = composed.info.get(id)!;
      const source = info.source || "";
      const owner = source ? canvas.sources[source]?.document : canvas.doc;
      const target = owner?.pages.find(p=>p.id===info.sourcePageId);
      if (!target) throw new Error("找不到组件画板 " + id);
      const key = JSON.stringify([source,target.id]);
      if (seen.has(key)) continue;
      seen.add(key);
      if (target.artPsd) {
        const file = path.resolve(path.dirname(source ? path.resolve(path.dirname(canvas.file),source) : canvas.file),target.artPsd.source);
        if (await files.read(file)) { inputs[key]=payload(await open(files,file,target.artPsd.documentId)); continue; }
      }
      await visit(target,source);
    }
  }
  await visit(page,"");
  return inputs;
}
export async function pagePsd(files: ArtifactFiles,args: Args,canvas: Canvas) {
  const {doc,sources,file} = canvas;
  if (args.command==="psd-import") {
    const input = await open(files,args.get("psd"));
    const {page,omitted,approximate} = await render({action:"import",document:doc,psd:payload(input)});
    await canvas.save({...doc,pages:[...doc.pages,page!]}); return {pageId:page!.id,omitted,approximate};
  }
  const page = canvas.select(), folder = path.dirname(file);
  if (args.command==="psd-bind") {
    const chosen = outputPath(args.get("psd"),".psd");
    const input = await open(files,chosen);
    const next = await bind(file,doc,page.id,input,sources);
    if (!input.asset.hasEmbeddedIdentity && !await files.read(sidecarName(chosen))) await files.put(sidecarName(chosen),JSON.stringify(makeSidecar(input.asset),null,2)+"\n");
    await canvas.update(next); return {binding:next.artPsd};
  }
  const bound = page.artPsd && path.resolve(folder,page.artPsd.source);
  const old = bound && await files.read(bound) ? await open(files,bound,page.artPsd!.documentId) : undefined;
  const componentFiles = await componentInputs(files,canvas,page);
  const inputs = {document:doc,pageId:page.id,sources,psd:old && payload(old),componentFiles};
  if (args.command==="psd-sync") {
    if (!old) throw new Error("请先绑定可读取的 PSD。");
    const options = await syncOptions(args,files);
    const pairFile = args.value("pairs");
    const pairs = pairFile && JSON.parse((await files.required(pairFile)).toString("utf8"));
    if (pairFile && (!pairs || typeof pairs !== "object" || Array.isArray(pairs) || Object.values(pairs).some(id=>typeof id!=="string"))) throw new Error("--pairs 需要图层 ID 到节点 ID 的 JSON 对象。");
    const result = await render({...inputs,action:"sync",pairs,...options});
    if (result.page) {
      let next = result.page;
      if (result.bytes) {
        const target = outputPath(args.value("out") ?? old.file.slice(0,-4)+"-sync-"+Date.now()+".psd",".psd");
        const bytes = codec.decode(result.bytes);
        const overwriteSource = path.relative(old.file,target)==="" && args.has("force");
        await files.put(target,bytes,overwriteSource);
        const output = createPsdStructure(parsePsdBinary(bytes),path.basename(target),await codec.hash(bytes));
        if (await files.read(sidecarName(target))) {
          if (!overwriteSource) throw new Error("目标切图配置已存在 " + sidecarName(target));
          await files.put(sidecarName(target),JSON.stringify(makeSidecar(output),null,2)+"\n");
        }
        const source = path.relative(folder,target).split(path.sep).join("/");
        if (!isPagePsdSource(source)) throw new Error("无法保存同步副本的相对路径。");
        next = {...next,artPsd:{source,documentId:output.documentId}};
      }
      await canvas.update(next);
    }
    return {changes:result.changes,applied:options.apply};
  }
  const target = outputPath(args.value("out") ?? path.join(folder,pagePsdFileName(page.name)),".psd");
  const source = path.relative(folder,target).split(path.sep).join("/");
  if (!isPagePsdSource(source)) throw new Error("无法保存 PSD 的相对路径。");
  for (const key of Object.keys(componentFiles)) {
    const [containing,id] = JSON.parse(key) as [string,string];
    const owner = containing ? sources[containing].document! : doc;
    const binding = owner.pages.find(p=>p.id===id)!.artPsd!;
    const ownerFile = containing ? path.resolve(folder,containing) : file;
    if (!path.relative(target,path.resolve(path.dirname(ownerFile),binding.source))) throw new Error("输出与组件源 PSD 路径相同。");
  }
  const previousConfig = await files.read(sidecarName(target));
  if (previousConfig && !(args.has("force") && bound && !path.relative(bound,target))) throw new Error("目标切图配置已存在 " + sidecarName(target));
  const result = await render({...inputs,action:"generate",source});
  const bytes = codec.decode(result.bytes!);
  await files.put(target,bytes,args.has("force"));
  if (previousConfig) {
    const output = createPsdStructure(parsePsdBinary(bytes),path.basename(target),await codec.hash(bytes));
    const configured = applyBoundPsdSidecar(output,JSON.parse(previousConfig.toString("utf8")),output.documentId);
    await files.put(sidecarName(target),JSON.stringify(makeSidecar(configured),null,2)+"\n");
  }
  const updated = result.page!;
  const owners = new Map<string,GameFlowDocument>([[file,{...doc,pages:doc.pages.map(p=>p.id===page.id?updated:p)}]]);
  for (const item of result.components ?? []) {
    const ownerFile = item.canvas ? path.resolve(folder,item.canvas) : file;
    const owner = owners.get(ownerFile) ?? sources[item.canvas]?.document;
    if (!owner) throw new Error("找不到组件源画布 " + item.canvas);
    const base = path.join(path.dirname(ownerFile),path.basename(item.name,".psd"));
    let next = base+".psd", n = 2;
    while (await files.read(next) || await files.read(sidecarName(next))) next = base+"-"+n++ +".psd";
    await files.put(next,codec.decode(item.base64),false);
    const component = await open(files,next);
    const registry = item.canvas ? await loadCanvasSources(owner,async relative=>
      parseGameFlowDocument((await files.required(path.resolve(path.dirname(ownerFile),relative))).toString("utf8"))) : sources;
    const boundPage = await bind(ownerFile,owner,item.pageId,component,registry);
    owners.set(ownerFile,{...owner,pages:owner.pages.map(p=>p.id===item.pageId?boundPage:p)});
  }
  for (const [ownerFile,owner] of owners) await files.put(ownerFile,serializeGameFlowDocument(owner));
  return {psd:target,binding:updated.artPsd,components:result.components?.length};
}

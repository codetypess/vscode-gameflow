import * as path from "node:path";
import { allocateElementId } from "../../shared/element-id";
import { planListPrefabExport } from "../../shared/list-prefab-export";
import { exportPrefabToDirectories, prefabFileName, readPrefabSnapshot, validPrefabTarget, type PrefabTarget, type ExportImageResolver } from "../../shared/prefab-export";
import { initialPrefabBase, inspectPrefab, mergePrefab, prefabTarget } from "../../shared/prefab-sync";
import { coordinatedBase } from "../../shared/page-sync";
import { readExportedSlice } from "../../shared/slice-resources";
import { describeChanges, syncChoices } from "../../shared/artifact-job";
import type { Args } from "./arguments";
import { type Canvas, syncOptions } from "./canvas";
import { ArtifactFiles, codec } from "./files";
import { prototypeExportPage } from "../../shared/prototype-export-page";
import { boundImages } from "./psd";
import { splitPsdBindingSource } from "../../shared/psd-binding-source";

export async function prefab(files: ArtifactFiles,args: Args,canvas: Canvas) {
  const {doc,sources} = canvas, page = canvas.select();
  const root = path.resolve(args.get("prefabs"));
  const relative = args.value("target")?.replaceAll("\\","/") ?? page.prefabSync?.target ?? prefabTarget({directory:doc.exportDirectory,name:prefabFileName(page)});
  const directory = path.posix.dirname(relative);
  const target = {name:path.posix.basename(relative),directory:directory==="."?undefined:directory};
  if (!validPrefabTarget(target) || prefabTarget(target)!==relative) throw new Error("无效的预制体相对路径 " + relative);
  const prefabs = files.directory(root);
  const resources = args.value("resources") ? files.directory(args.get("resources")) : undefined;
  const inspect = (file: PrefabTarget) => readPrefabSnapshot(prefabs,file,codec.hash,resources);
  const options = await syncOptions(args,files);
  const isExport = args.command==="prefab-export", binding = args.command==="prefab-bind";
  const mode = options.direction==="proto" ? "push" : options.direction==="psd" ? "pull" : "review";
  const bound = new Map<string, { file: string; layerPath?: string }>();
  for (const owner of [{source:"",document:doc},...Object.values(sources)]) {
    const folder = path.dirname(owner.source ? path.resolve(path.dirname(canvas.file),owner.source) : canvas.file);
    for (const board of owner.document?.pages ?? []) if (board.artPsd) {
      const { file, layerPath } = splitPsdBindingSource(board.artPsd.source);
      bound.set(board.artPsd.documentId, { file: path.resolve(folder, file), layerPath });
    }
  }
  const cache = new Map<string,ReturnType<typeof boundImages>>();
  const resolve: ExportImageResolver = async ref => {
    const id = ref.source?.documentId, source = id && bound.get(id);
    if (id && source && ref.source && await files.read(source.file)) {
      if (!cache.has(id)) cache.set(id,boundImages(files, source.file, id, source.layerPath));
      const entry = (await cache.get(id)!)[ref.source.layerId];
      if (!entry || !("image" in entry)) return {status:"error",error:entry?.error ?? "来源图层已删除或取消导出 " + ref.path};
      if (entry.image.path!==ref.path) return {status:"error",error:"来源切图已改名，请重新绑定 " + entry.image.path};
      return {status:"ready",image:entry.image};
    }
    if (!resources) return {status:"error",error:"缺少资源根目录 --resources"};
    const found = await readExportedSlice(ref.path,{read:resources.read,hash:codec.hash,encode:bytes=>Buffer.from(bytes).toString("base64")});
    return found.description && found.base64 ? {status:"ready",image:{path:found.description.path,description:found.description,base64:found.base64}}
      : {status:"error",error:found.error || "无法读取 " + ref.path};
  };
  const cells = await planListPrefabExport(doc,mode==="push"?prototypeExportPage(page):page,sources,()=>resolve,inspect,target,binding || mode==="pull" ? "pull" : "export");
  const {plan} = cells;
  Object.assign(plan.batch,target);
  const snapshot = await readPrefabSnapshot(prefabs,target,codec.hash,resources,plan.batch.images.map(img=>({path:img.path,nineGrid:img.description.nineGrid})));
  let batch = plan.batch, updated = page, writePrefab = true, added: string[] = [];
  if (snapshot.prefab) {
    await cells.locateDiskBindings(snapshot.prefab);
    let serial = 0;
    const review = inspectPrefab(doc,page,relative,snapshot.prefab,snapshot.metadata,cells.refs,binding?"pull":mode,
      binding ? undefined : {batch,skins:snapshot.skins,overrides:plan.overrides},
      reserved=>allocateElementId(reserved,()=> (++serial).toString(36).padStart(8,"0")));
    if (binding) {
      const base = coordinatedBase(doc.documentId,page.id,relative,review.comparison,review.comparison);
      const nodes = base.nodes.map(n=>({...n,layer:review.nativeIds.get(n.id) ?? n.layer ?? n.id}));
      await canvas.update({...page,prefabSync:{version:1,documentId:doc.documentId,pageId:page.id,target:relative,nodes}});
      return {target:relative,pageId:page.id};
    }
    if (isExport) throw new Error("预制体已存在，请使用 prefab-sync 比较并更新 " + relative);
    const changes = describeChanges(review.comparison);
    if (!options.apply) return {target:relative,changes,missing:plan.missing,applied:false};
    const merge = mergePrefab(review,syncChoices(changes,options.choices,options.direction),batch,mode);
    batch = merge.batch; updated = merge.page; added = merge.added; writePrefab = mode!=="pull" && merge.changed;
  } else {
    if (!isExport) throw new Error("找不到目标预制体 " + relative + "，首次导出使用 prefab-export。");
    updated = {...page,prefabSync:initialPrefabBase(doc,page,relative,plan.overrides)};
  }
  if (plan.missing.length && !args.has("allow-missing")) throw new Error("缺少图片资源 "+JSON.stringify(plan.missing));
  if (!resources && mode!=="pull") throw new Error("写入预制体需要 --resources。");
  await exportPrefabToDirectories(resources ?? prefabs,prefabs,batch,codec,{hash:snapshot.hash,writePrefab,added,source:mode==="pull"?"prefab":undefined},()=>canvas.update(updated));
  return {target:relative,pageId:page.id,applied:true,missing:plan.missing};
}

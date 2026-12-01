import { CANVAS_INSTANCE_LAYOUT_KEYS, type GameFlowDocument, type GameFlowNode, type GameFlowPage } from "./model";
import { COMPONENTS, pageRootType } from "./ui-components";
import { builtinImage, builtinPath, type ImageSlot, type ImageSlotField } from "./image-slots";
import { isSliceResourcePath, type SliceResourceDescription, type SliceResourceRef } from "./slice-resources";
import { parseResourceManifest, RESOURCE_MANIFEST, type ResourceManifest } from "./psd-export";
import { exportDirectoryError, prefabExportDirectoryError } from "./export-directory";
import { validatePng, type ExportCodec, type ResourceDirectory } from "./psd-export-directory";
import { mergeLayaMeta, resourceUuid } from "./laya-meta";
import type { NineGrid } from "./psd-meta";
import { sameGrid } from "./psd-builtin";
import { builtinResource } from "./builtin-image";
import { prefabExportNameIssue } from "./prefab-export-name";
import { prefabExportPage } from "./prefab-node-export";
import { collectPrefabOverrides, writePrefabOverrides, type PrefabOverrides, type OverrideResources } from "./prefab-overrides";
import type { CanvasSources } from "./canvas-references";
import { customImageDescription, customImagePath } from "./custom-images";
export { resourceUuid } from "./laya-meta";

export interface PrefabImage { path: string; base64: string; description: SliceResourceDescription; expectedUuid?:string }
export function referencedCellUuids(root: Record<string,unknown>) {
  const uuids = new Set<string>();
  JSON.stringify(root,(key,value) => {
    if (key === "cellPrefab" && typeof value?._$uuid === "string") uuids.add(value._$uuid);
    if (key === "_$prefab" && typeof value === "string") uuids.add(value);
    return value;
  });
  return uuids;
}
export interface CellPrefabFile extends PrefabTarget { uuid: string; hash: string | null; metaChanged?: boolean; prefab?: Record<string,unknown> }
export interface PrefabExportBatch { cells?: CellPrefabFile[]; name: string; directory?: string; prefab: Record<string, unknown>; images: PrefabImage[] }
export interface PrefabTarget {name:string;directory?:string}
export interface ImageMetaTarget {path:string; nineGrid:NineGrid|null; sha256?:string}
export interface PrefabMetadataReview {
  prefabMetaChanged: boolean;
  images: Record<string, {uuid:string; changed:boolean}>;
  legacyBuiltinSkins?: Record<string, string>;
}
export interface PrefabSnapshot {uuid?:string;prefab:Record<string,unknown>|null;hash:string|null;root:string;version:number;skins?:Record<string,string>;metadata?:PrefabMetadataReview}
export interface PrefabWriteGuard {hash:string|null; writePrefab:boolean; added:string[]; source?:"prefab"|"psd"}
export function validPrefabTarget(value:unknown):value is PrefabTarget {
  const t=value as PrefabTarget|undefined;
  return !!t && typeof t.name==="string" && /^[^\\/:*?"<>|\x00-\x1f]{1,128}\.lh$/.test(t.name) && !t.name.includes("..") && !/^(con|prn|aux|nul|com[1-9]|lpt[1-9])\./i.test(t.name) && !exportDirectoryError(t.directory);
}
export async function readPrefabSnapshot(directory:ResourceDirectory,target:PrefabTarget,hash:ExportCodec["hash"],resources?:ResourceDirectory,images:ImageMetaTarget[]=[]) {
  if(!validPrefabTarget(target)) throw new Error("预制体路径无效。");
  const file = [target.directory,target.name].filter(Boolean).join("/");
  const data=await directory.read(file);
  const meta = mergeLayaMeta(file, await directory.read(file+".meta"));
  if(!data) return {prefab:null,hash:null,uuid:meta.uuid};
  if(data.length>8*1024*1024) throw new Error("预制体超过 8 MB。");
  const prefab=JSON.parse(new TextDecoder().decode(data));
  if(!prefab || typeof prefab!=="object" || Array.isArray(prefab)) throw new Error("预制体根节点无效。");
  const skins:Record<string,string>={};
  const metadata:PrefabMetadataReview = {prefabMetaChanged:!!meta.bytes, images:{}};
  if(resources) {
    const needed=new Set<string>();
    JSON.stringify(prefab,(key,value)=>{
      if(["skin","normalSkin","selectedSkin","disabledSkin"].includes(key) && typeof value==="string" && value.startsWith("res://")) needed.add(value);
      return value;
    });
    const raw=needed.size || images.length ? await resources.read(RESOURCE_MANIFEST) : null;
    if(raw && raw.length>8*1024*1024) throw new Error("资源来源清单超过 8 MB。");
    const entries=raw ? parseResourceManifest(JSON.parse(new TextDecoder().decode(raw))).resources : [];
    const records=new Map(entries.map(entry=>[entry.file,entry]));
    const listings=new Map<string,Set<string>>();
    for(const image of images) {
      if(!isSliceResourcePath(image.path)) throw new Error("图片资源路径无效。");
      const slash=image.path.lastIndexOf("/"),folder=slash<0?"":image.path.slice(0,slash);
      let files=listings.get(folder);
      if(!files) {
        files=new Set(await resources.list(folder || undefined));
        listings.set(folder,files);
      }
      const meta=mergeLayaMeta(image.path,await resources.read(image.path+".meta"),image.nineGrid);
      const entry=records.get(image.path);
      let changed=!!meta.bytes || !files.has(image.path.slice(slash+1)) || !entry || !sameGrid(entry.nineGrid,image.nineGrid);
      if(image.sha256 && !changed) {
        const pixels=await resources.read(image.path);
        changed=!pixels || entry?.sha256!==image.sha256 || await hash(pixels)!==image.sha256;
      }
      metadata.images[image.path]={uuid:meta.uuid,changed};
      const url="res://"+meta.uuid;
      if(needed.delete(url)) skins[url]=image.path;
    }
    if(needed.size) {
      const paths=entries.map(r=>r.file).filter(p=>isSliceResourcePath(p) && !metadata.images[p]).sort((a,b)=>Number(needed.has(resourceUrl(b)))-Number(needed.has(resourceUrl(a))));
      for(let i=0;i<paths.length && needed.size;i+=16) {
        await Promise.all(paths.slice(i,i+16).map(async path=>{
          const bytes=await resources.read(path+".meta");
          if(!bytes || bytes.length>1024*1024) return;
          let meta;try {meta=JSON.parse(new TextDecoder().decode(bytes));}catch{return;}
          const url="res://"+meta?.uuid;
          if(needed.delete(url)) {
            skins[url]=path;
            const entry=records.get(path)!;
            const builtin=builtinResource(path,entry);
            const target=builtin && builtinPath(builtin.id);
            if(target && metadata.images[target]) {
              const png=await resources.read(path);
              if(png && await hash(png)===entry.sha256) (metadata.legacyBuiltinSkins??={})[url]=target;
            }
          }
        }));
      }
    }
  }
  return {prefab:prefab as Record<string,unknown>,uuid:meta.uuid,hash:await hash(data),skins,metadata};
}
export interface MissingImage { nodeId: string; nodeName: string; slot: ImageSlotField; path: string; error: string }
export interface PrefabPlan { batch: PrefabExportBatch; missing: MissingImage[]; overrides?: Map<string, PrefabOverrides> }
export type ExportImageResolver = (ref: SliceResourceRef) => Promise<{ status: "ready"; image: PrefabImage } | { status: "error"; error: string }>;

export const resourceUrl = (path: string) => "res://" + resourceUuid(path);
const scriptPath = (type: string) => "../src/game/app/core/ui/" + "ui-" + type.slice(2).replace(/([a-z0-9])([A-Z])/g, "$1-$2").toLowerCase() + ".ts";
export const nodeSlots = (node: GameFlowNode): [ImageSlotField, ImageSlot | null | undefined][] => node.type === "button" ? [["normalSkin",node.normalSkin],["selectedSkin",node.selectedSkin],["disabledSkin",node.disabledSkin]] : node.type === "image" ? [["image",node.image === undefined && node.sliceResource ? { art: node.sliceResource } : node.image]] : [];
export function prefabFileName(page: Pick<GameFlowPage, "name" | "exportName">): string {
  let name=(page.exportName ?? page.name).replace(/[\\/:*?"<>|\x00-\x1f]/g,"_").replace(/[ .]+$/g, "").slice(0,120);
  if(!name)name="page";
  if(/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(name))name="_"+name;
  return name+".lh";
}

export async function planPrefabExport(document: GameFlowDocument, page: GameFlowPage, resolve: ExportImageResolver,
  cellUuid?: (node: GameFlowNode) => string, prefabUuid?: (node: GameFlowNode) => string | undefined,
  context: {document:GameFlowDocument; sources:CanvasSources; containing:string} & Pick<OverrideResources,"cell"|"path"> = {document,sources:{},containing:""}): Promise<PrefabPlan> {
  const issue = prefabExportDirectoryError(document.exportDirectory) ?? prefabExportNameIssue(document, page);
  if (issue) throw new Error(issue);
  page = prefabExportPage(page);
  const images = new Map<string,PrefabImage>(), refs = new Map<string,string>(), missing: MissingImage[] = [];
  async function imageUrl(node:GameFlowNode, field:ImageSlotField, slot:ImageSlot|null|undefined, owner=node) {
    const path = slot?.art?.path ?? (slot?.custom ? customImagePath(slot.custom) : slot?.builtin ? builtinPath(slot.builtin) : undefined);
    if (!slot || !path) return "";
    const unavailable = (error:string) => {
      missing.push({nodeId:owner.id,nodeName:node.name,slot:field,path,error});
      return path;
    };
    if (slot.art) {
      const result = await resolve(slot.art);
      if (result.status === "error") return unavailable(result.error);
      images.set(result.image.path,result.image);
      return resourceUrl(result.image.path);
    } else if (slot.custom) {
      images.set(path, { path, base64: slot.custom.dataUri.split(",")[1], description: customImageDescription(slot.custom) });
    } else {
      const builtin = builtinImage(slot.builtin!);
      if (!builtin) return unavailable("内置图片不存在");
      images.set(path,{path,base64:builtin.dataUri.split(",")[1],description:{path,width:builtin.width,height:builtin.height,nineGrid:builtin.nineGrid,source:{documentId:"gameflow-builtin",psdName:"builtin.psd",sourceHash:"0".repeat(64)},layerId:builtin.id,layerName:builtin.name,shared:true}});
    }
    return resourceUrl(path);
  }
  for (const node of page.nodes) for (const [field,slot] of nodeSlots(node)) refs.set(node.id+":"+field,await imageUrl(node,field,slot));
  const overrides = await collectPrefabOverrides(context.document, page, context.sources, context.containing, {
    path:context.path,cell:context.cell ?? cellUuid,
    image:(node,field,owner)=>imageUrl(node,field,nodeSlots(node).find(([key])=>key===field)?.[1],owner)
  });
  // Missing references retain their portable path; successful images use importer UUIDs.
  const failed = new Set(missing.map(item=>item.path));
  const skin = (node:GameFlowNode,field:ImageSlotField) => refs.get(node.id+":"+field) ?? "";
  const nodeRecord = (node:GameFlowNode): Record<string,unknown> => {
    const type=COMPONENTS[node.type].laya, widget=node.widget ?? {}, style=node.style ?? {};
    const reference = node.prefab ? prefabUuid?.(node) : undefined;
    if (node.prefab && !reference) throw new Error(node.name + " 的画布引用尚未解析。");
    const referenceLayout=Object.fromEntries(Object.entries(node.layout??{}).filter(([key])=>CANVAS_INSTANCE_LAYOUT_KEYS.includes(key)));
    const record:Record<string,unknown> = reference
      ? {"_$id":node.id,"_$prefab":reference,name:node.variableName ?? node.name,...node.frame,...referenceLayout,...node.transform}
      : {"_$id":node.id,"_$type":type,name:node.variableName ?? node.name,scriptPath:scriptPath(type),...node.frame,...node.layout,...node.transform};
    if (reference) {
      if (node.variableName) record._$var = true;
      if (node.hidden) record.visible = false;
      if (style.opacity!==undefined) record.alpha = style.opacity;
      const patches = overrides.get(node.id);
      if (patches) writePrefabOverrides(record, patches);
      return record;
    }
    if (node.type === "list") {
      record.scrollType = node.layout?.scrollType ?? (node.layout?.direction === "vertical" ? 1 : 2);
      if (node.cellPrefab) {
        const uuid = "uuid" in node.cellPrefab ? node.cellPrefab.uuid : cellUuid?.(node);
        if (!uuid) throw new Error(node.name + " 的列表项模板尚未解析。");
        record.cellPrefab = { "_$uuid": uuid, "_$type": "Prefab" };
      }
    }
    if (node.variableName) record._$var=true;
    if (node.hidden) record.visible=false;
    if (style.opacity!==undefined) record.alpha=style.opacity;
    if (node.type === "image") {
      record.skin = skin(node,"image");
      record.imageFit = widget.imageFit ?? "fill";
      if (widget.color !== undefined) record.color = widget.color;
    }
    if (node.type === "button") for(const field of ["normalSkin","selectedSkin","disabledSkin"] as const) record[field]=skin(node,field);
    if (node.type === "text" || node.type === "input") {
      record.text=node.text ?? "";
      for(const key of ["fontSize","color","italic","underline","strikethrough"] as const) if(style[key]!==undefined) record[key]=style[key];
      if(style.fontWeight!==undefined) record.bold=style.fontWeight>=600;
      if(style.textAlign) record.align=style.textAlign;
      if(node.type === "text") record.wordWrap=widget.wordWrap ?? true;
    }
    for(const [key,value] of Object.entries(widget)) {
      if(["skinNodeId","optionNodeIds","textLabelNodeId"].includes(key)) continue;
      if (key === "password") record.type = value ? "password" : "text";
      else record[key==="options"?"labels":key==="placeholder"?"prompt":key]=value;
    }
    if (widget.skinNodeId) record.skin={"_$ref":widget.skinNodeId};
    if (widget.textLabelNodeId) record.textLabel={"_$ref":widget.textLabelNodeId};
    if (widget.optionNodeIds) record.options=widget.optionNodeIds.map(id=>id ? {"_$ref":id}:null);
    const children=page.nodes.filter(child=>child.parentId===node.id).map(nodeRecord);
    if(children.length) record._$child=children;
    return record;
  };
  const root=pageRootType(page);
  const componentRoot=page.componentRootId ? page.nodes.find(node=>node.id===page.componentRootId) : undefined;
  if(page.componentRootId && (!componentRoot || componentRoot.parentId || componentRoot.prefab || componentRoot.type!=="container" || root!=="UIBox" || page.nodes.some(node=>node.id!==componentRoot.id && !node.parentId))) {
    const type=componentRoot ? componentRoot.prefab ? "Prefab 引用" : COMPONENTS[componentRoot.type].laya : "已删除节点";
    throw new Error(`根节点不能为 ${type}，组件预制体仅支持单一 UIBox 根。`);
  }
  let prefab:Record<string,unknown>;
  if(componentRoot) {
    const promoted=nodeRecord(componentRoot);
    const {_$child,...fields}=promoted;
    delete fields._$id;delete fields._$type;delete fields.name;delete fields.scriptPath;delete fields.x;delete fields.y;delete fields._$var;
    prefab={...fields,"_$ver":1,"_$id":page.id,"_$type":root,name:page.exportName,scriptPath:scriptPath(root),width:componentRoot.frame.width,height:componentRoot.frame.height,...(_$child ? {"_$child":_$child} : {})};
  } else {
    prefab={"_$ver":1,"_$id":page.id,"_$type":root,name:page.exportName,scriptPath:scriptPath(root),width:page.frame.width,height:page.frame.height,...page.layout,"_$child":page.nodes.filter(node=>!node.parentId).map(nodeRecord)};
  }
  return {batch:{name:prefabFileName(page),directory:document.exportDirectory,prefab,images:[...images.values()].filter(image=>!failed.has(image.path))},missing,overrides};
}

export function isPrefabExportBatch(value: unknown): value is PrefabExportBatch {
  if(!value || typeof value!=="object" || Array.isArray(value)) return false;
  const batch=value as PrefabExportBatch;
  if(typeof batch.name!=="string" || !/^[^\\/:*?"<>|\x00-\x1f]{1,128}\.lh$/.test(batch.name) || batch.name.includes("..") || /^(con|prn|aux|nul|com[1-9]|lpt[1-9])\./i.test(batch.name) || exportDirectoryError(batch.directory) || !batch.prefab || Array.isArray(batch.prefab) || typeof batch.prefab!=="object" || !Array.isArray(batch.images) || batch.images.length>512) return false;
  let size:number; try { size=JSON.stringify(batch.prefab).length; } catch { return false; } if(size>8*1024*1024) return false;
  if (batch.cells !== undefined) {
    if (!Array.isArray(batch.cells) || batch.cells.length > 512) return false;
    const targets = new Set([[batch.directory,batch.name].filter(Boolean).join("/").toLowerCase()]);
    for (const cell of batch.cells) {
      if (!validPrefabTarget(cell) || typeof cell.uuid !== "string" || !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(cell.uuid)) return false;
      const path = [cell.directory,cell.name].filter(Boolean).join("/").toLowerCase();
      if (targets.has(path) || !(cell.hash === null ? ["UIBox","UIStack","UITop","UIScene"].includes(String(cell.prefab?._$type)) : typeof cell.hash === "string" && /^[a-f0-9]{64}$/.test(cell.hash) && !cell.prefab)) return false;
      targets.add(path);
      size += JSON.stringify(cell).length;
      if (size > 16*1024*1024) return false;
    }
  }
  const paths=new Set<string>();
  return batch.images.every(image=>{
    size+=typeof image?.base64==="string"?image.base64.length:Infinity;
    if(!image || !isSliceResourcePath(image.path) || paths.has(image.path) || !/^[A-Za-z0-9+/]+={0,2}$/.test(image.base64) || image.base64.length%4 || size>48*1024*1024 || image.description?.path!==image.path || (image.expectedUuid!==undefined && typeof image.expectedUuid!=="string")) return false;
    paths.add(image.path);
    try { parseResourceManifest({schema:"gameflow.resources",version:2,resources:[{...image.description,name:image.path.slice(image.path.lastIndexOf("/")+1,-4),file:image.path,sha256:"0".repeat(64)}]});return true;}catch{return false;}
  });
}

/** Older one-step callers have no review decisions. Merge generated nodes by identity
 * while keeping the existing hierarchy, engine-only children and custom properties. */
function mergeGeneratedPrefab(existing:Record<string,unknown>, generated:Record<string,unknown>) {
  type Node = Record<string,unknown>;
  const children=(node:Node):Node[]=>{
    if(node._$child===undefined) return [];
    if(!Array.isArray(node._$child) || node._$child.some(n=>!n || typeof n!=="object" || Array.isArray(n)))
      throw new Error("预制体子节点格式无效。");
    return node._$child;
  };
  function index(root:Node) {
    const nodes=new Map<string,Node>();
    const visit=(node:Node)=>{
      if(typeof node._$id==="string") {
        if(nodes.has(node._$id)) throw new Error("预制体节点 ID 重复："+node._$id);
        nodes.set(node._$id,node);
      }
      children(node).forEach(visit);
    };
    visit(root);
    return nodes;
  }
  if(existing._$id!==generated._$id || existing._$type!==generated._$type) throw new Error("预制体页面身份或根类型不匹配。");
  const oldNodes=index(existing), newNodes=index(generated);
  function merge(old:Node|undefined,next:Node|undefined):Node {
    if(old && next && old._$type!==next._$type) throw new Error("预制体控件类型已变化："+old._$id);
    const node={...old,...next};
    if (old?._$prefab && next?._$prefab) {
      // The legacy writer has no recorded common version. Match sparse patches by template path.
      const patches:PrefabOverrides=children(next).filter(child=>child._$override).map(child=>{
        const {_$override,...fields}=child;
        return {path:Array.isArray(_$override)?_$override:[String(_$override)],fields:fields as PrefabOverrides[number]["fields"]};
      });
      node._$child=children(old);
      writePrefabOverrides(node,patches);
      return node;
    }
    if(old?._$child!==undefined || next?._$child!==undefined) {
      const kept=old ? children(old).map(child=>merge(child,newNodes.get(String(child._$id)))) : [];
      const added=next ? children(next).filter(child=>!oldNodes.has(String(child._$id))).map(child=>merge(undefined,child)) : [];
      node._$child=[...kept,...added];
    }
    return node;
  }
  return merge(existing,generated);
}

/** Preflight both roots, then commit all images, importer metadata, ledger and prefab with rollback. */
export async function exportPrefabToDirectories(resources:ResourceDirectory, prefabs:ResourceDirectory, batch:PrefabExportBatch, codec:ExportCodec,guard?:PrefabWriteGuard,finish?:()=>Promise<void>):Promise<number> {
  if(!isPrefabExportBatch(batch)) throw new Error("预制体导出请求无效。");
  const target=[batch.directory,batch.name].filter(Boolean).join("/");
  const original=await prefabs.read(target);
  const targetHash=guard ? guard.hash : original ? await codec.hash(original) : null;
  const assertReviewed=async(bytes:Uint8Array|null)=>{
    if((bytes ? await codec.hash(bytes) : null)!==targetHash) throw new Error("预制体目标已变化，请重新比较并合并。");
  };
  if(guard) await assertReviewed(original);
  if(guard?.source==="prefab") {
    if(!original || guard.writePrefab || batch.images.length || batch.cells?.length) throw new Error("从预制体读取时来源必须存在且只读。");
    await finish?.();
    return 0;
  }
  const incremental=!!guard?.hash;
  const ledgerBytes=!incremental || batch.images.length ? await resources.read(RESOURCE_MANIFEST) : null;
  if(ledgerBytes && ledgerBytes.length>8*1024*1024)throw new Error("资源来源清单超过 8 MB。");
  const ledger:ResourceManifest=ledgerBytes?parseResourceManifest(JSON.parse(new TextDecoder().decode(ledgerBytes))):{schema:"gameflow.resources",version:2,resources:[]};
  const records=new Map(ledger.resources.map(item=>[item.file,item]));
  const staged:{directory:ResourceDirectory;path:string;bytes:Uint8Array|null;before:Uint8Array|null}[]=[];
  const urls=new Map<string,string>();
  const stage=async(directory:ResourceDirectory,path:string,bytes:Uint8Array|null,before:Uint8Array|null)=>{
    if(path===RESOURCE_MANIFEST && bytes && bytes.length>8*1024*1024)throw new Error("生成的来源清单超过 8 MB。");
    const folder=path.includes("/")?path.slice(0,path.lastIndexOf("/")):undefined,name=path.slice(path.lastIndexOf("/")+1);
    for(const existing of await directory.list(folder)) if(existing.toLowerCase()===name.toLowerCase() && existing!==name) throw new Error(path+" 存在大小写冲突。");
    staged.push({directory,path,bytes,before});
  };
  let ledgerChanged=false;
  for(const image of batch.images){
    const bytes=codec.decode(image.base64),d=image.description;
    validatePng(bytes,d.width,d.height);
    const previous=records.get(image.path),exists=await resources.read(image.path);
    if(exists && !d.shared && (!previous || previous.source.documentId!==d.source.documentId)) throw new Error(image.path+" 已有其他来源的资源，请先处理冲突。");
    const sha256=await codec.hash(bytes);
    const diskHash=exists ? await codec.hash(exists) : null;
    // A reviewed merge keeps engine-edited pixels. Changes to slice geometry can
    // regenerate compacted pixels when the previous export still owns the file.
    const gridChanged=previous && !sameGrid(previous.nineGrid,d.nineGrid);
    const keepPixels=guard?.source!=="psd" && incremental && exists && !(gridChanged && previous.sha256===diskHash);
    if(!previous || !incremental || gridChanged || !exists || guard?.source==="psd" && (previous.sha256!==sha256 || previous.source.sourceHash!==d.source.sourceHash)) {
      if(keepPixels) validatePng(exists,d.width,d.height);
      const record={...previous,...d,name:image.path.slice(image.path.lastIndexOf("/")+1,-4),file:image.path,sha256:keepPixels ? diskHash! : sha256};
      if(!d.logicalSize) delete record.logicalSize;
      records.set(image.path,record);
      ledgerChanged=true;
    }
    const oldMeta=await resources.read(image.path+".meta");
    const meta=mergeLayaMeta(image.path,oldMeta,d.nineGrid);
    if(image.expectedUuid!==undefined && image.expectedUuid!==meta.uuid) throw new Error(image.path+".meta 的 UUID 在审阅后已变化，请重新比较。");
    urls.set(resourceUrl(image.path),"res://"+meta.uuid);
    await stage(resources,image.path+".meta",meta.bytes,oldMeta);
    await stage(resources,image.path,diskHash===sha256 || keepPixels ? null : bytes,exists);
  }
  if(!incremental || ledgerChanged) await stage(resources,RESOURCE_MANIFEST,new TextEncoder().encode(JSON.stringify({...ledger,version:2,resources:[...records.values()].sort((a,b)=>a.file.localeCompare(b.file))},null,2)+"\n"),ledgerBytes);
  for (const cell of batch.cells ?? []) {
    const path = [cell.directory,cell.name].filter(Boolean).join("/");
    const before = await prefabs.read(path), oldMeta = await prefabs.read(path+".meta");
    const meta = mergeLayaMeta(path,oldMeta);
    if ((before ? await codec.hash(before) : null) !== cell.hash || meta.uuid !== cell.uuid)
      throw new Error(path + " 引用模板在审阅后已变化，请重新比较。");
    await stage(prefabs,path+".meta",meta.bytes,oldMeta);
    const bytes = cell.prefab ? new TextEncoder().encode(JSON.stringify(cell.prefab,(key,value) =>
      ["skin","normalSkin","selectedSkin","disabledSkin"].includes(key) && urls.has(value) ? urls.get(value) : value,2)+"\n") : null;
    await stage(prefabs,path,bytes,before);
  }
  const oldPrefabMeta=await prefabs.read(target+".meta");
  await stage(prefabs,target+".meta",mergeLayaMeta(target,oldPrefabMeta).bytes,oldPrefabMeta);
  if(!guard || guard.writePrefab) {
    const added=new Set(guard?.added);
    let prefab=JSON.parse(JSON.stringify(batch.prefab),function(key,value){
      return (!incremental || added.has(this._$id)) && ["skin","normalSkin","selectedSkin","disabledSkin"].includes(key) && typeof value==="string" && urls.has(value) ? urls.get(value) : value;
    });
    if(!guard && original) prefab=mergeGeneratedPrefab(JSON.parse(new TextDecoder().decode(original)),prefab);
    await stage(prefabs,target,new TextEncoder().encode(JSON.stringify(prefab,null,2)+"\n"),original);
  }
  let backupSize=0;
  for(const item of staged) {
    if(item.bytes) backupSize+=item.before?.length??0;
    if(backupSize>48*1024*1024) throw new Error("待替换文件总大小超过 48 MB。");
    const now=await item.directory.read(item.path);
    if((now===null)!==(item.before===null) || now && item.before && await codec.hash(now)!==await codec.hash(item.before))
      throw new Error(item.path+" 在检查期间被修改。");
  }
  const touched:(typeof staged[number] & {bytes:Uint8Array})[]=[];
  try {
    for(const item of staged) {
      if(!item.bytes) continue;
      const folder=item.path.includes("/")?item.path.slice(0,item.path.lastIndexOf("/")):undefined;
      if(folder) await item.directory.mkdir(folder);
      if(item.directory===prefabs && item.path===target) await assertReviewed(await prefabs.read(target));
      touched.push({...item,bytes:item.bytes});await item.directory.write(item.path,item.bytes);
    }
    if(guard && !guard.writePrefab) await assertReviewed(await prefabs.read(target));
    await finish?.();
  } catch(error) {
    const failed:string[]=[];
    for(const item of touched.reverse()) try {
      const now=await item.directory.read(item.path);
      if(now && await codec.hash(now)===await codec.hash(item.bytes)) {
        if(item.before) await item.directory.write(item.path,item.before); else await item.directory.remove(item.path);
      } else if(now && (!item.before || await codec.hash(now)!==await codec.hash(item.before)) || !now && item.before) failed.push(item.path);
    } catch {failed.push(item.path);}
    throw new Error("导出失败："+String(error)+(failed.length?"；需检查："+failed.join("、"):"；已恢复本次写入。"));
  }
  return batch.images.length;
}

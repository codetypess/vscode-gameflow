import type { CanvasReference, Frame, GameFlowDocument, GameFlowPage } from "./model";
import { resolveCanvasSource } from "./canvas-references";
import { allocateElementId, reserveDocumentElementIds } from "./element-id";
import { inheritedFlag, makeNode } from "./editor-ops";
import { COMPONENTS, COMPONENT_TYPES, pageRootType } from "./ui-components";
import { applyPrototypeTree, compareTrees, coordinatedBase, frameFields, plannedTrees, prototypeTree, syncSubtree, type Decision, type SyncNode } from "./page-sync";
import { nodeSlots, type PrefabExportBatch, type PrefabMetadataReview, referencedCellUuids, resourceUrl } from "./prefab-export";
import { applyNodeProperty, applyNodeRecordProperty, applyPageProperty, applyRootRecordProperty, prefabPropertyNames, prototypeNodeProperties, prototypePageProperties, recordNodeProperties, recordPageProperties, sameSyncProperty } from "./prefab-sync-properties";
import { isSliceResourcePath } from "./slice-resources";
import { builtinPath, BUILTIN_SOURCE } from "./builtin-image";
import { excludedPrefabNodeIds, prefabExportPage } from "./prefab-node-export";
import { mapOverrideBindings, readPrefabOverrides, withoutLegacyVariableOverrides, writePrefabOverrides, type PrefabOverrides } from "./prefab-overrides";

type RecordNode = Record<string,unknown>;
export type PrefabBase = NonNullable<GameFlowPage["prefabSync"]>;
export const prefabTarget = (target:{name:string;directory?:string}) => [target.directory,target.name].filter(Boolean).join("/");
const record = (o:unknown):o is RecordNode => !!o && typeof o==="object" && !Array.isArray(o);
const referenceManagedFields=new Set([
  "_$id","_$type","_$prefab","_$child","name","scriptPath","visible","alpha",...frameFields,
  "left","right","top","bottom","centerX","centerY","layoutUnit","widthMode","heightMode","crossAxisMode","positionOffsetX","positionOffsetY",
  "paddingLeft","paddingRight","paddingTop","paddingBottom","gap","gapX","gapY","align","valign","direction","wrapCount","clipContent","scrollX","scrollY",
  "anchorX","anchorY","scaleX","scaleY","skewX","skewY","rotation"
]);
function children(node:RecordNode):RecordNode[] {
  if (node._$child===undefined) return [];
  if (!Array.isArray(node._$child) || !node._$child.every(record)) throw new Error("预制体子节点格式无效："+node.name);
  return node._$child;
}
function walk(node:RecordNode, visit:(node:RecordNode)=>void) {
  visit(node);
  children(node).forEach(child=>walk(child,visit));
}
const free = (o:RecordNode) => ["left","right","top","bottom","centerX","centerY"].every(k=>o[k]==null) && o.widthMode!=="measured" && o.heightMode!=="measured";
function prototypeNodes(page:GameFlowPage, overrides?: ReadonlyMap<string, PrefabOverrides>) {
  const raw=new Map(page.nodes.map(node=>[node.id,node]));
  const nodes=prototypeTree(page, undefined, true).map(n=>{
    const node=raw.get(n.id)!;
    const parent=raw.get(n.parent);
    const properties=prototypeNodeProperties(node);
    if (overrides && node.prefab) properties.instanceOverrides=overrides.get(node.id) ?? [];
    return {...n,properties,...(free({...node.layout}) && !["hbox","vbox","grid","list"].includes(parent?.type??"")?node.frame:{})};
  });
  return [{id:page.id,name:page.name,type:"container" as const,parent:"",text:"",frame:{...page.frame},root:true,layer:page.id,properties:prototypePageProperties(page)},...nodes];
}
export const prefabChangeName = (change:{field:string;property?:string}) => change.field==="property" ? prefabPropertyNames[change.property??""]??change.property??"属性" : undefined;
export function initialPrefabBase(document:GameFlowDocument,page:GameFlowPage,target:string,overrides?: ReadonlyMap<string, PrefabOverrides>):PrefabBase {
  return {version:1,documentId:document.documentId,pageId:page.id,target,nodes:prototypeNodes(prefabExportPage(page),overrides).map(n=>({...n,layer:n.id}))};
}

function withoutLegacyVariableProperties(node: SyncNode): SyncNode {
  const properties = node.properties && {...node.properties};
  if (properties) {
    delete properties.variableName;
    if (properties.instanceOverrides) properties.instanceOverrides = withoutLegacyVariableOverrides(properties.instanceOverrides as PrefabOverrides);
  }
  const undecided = node.undecided?.filter(field => field !== "property:variableName");
  return {...node,properties,undecided:undecided?.length ? undecided : undefined};
}

function baseSignature(base:PrefabBase | undefined) {
  return JSON.stringify(base, (_key, value:unknown) => {
    if (!record(value)) return value;
    return Object.fromEntries(Object.keys(value).sort().map(key => [key,value[key]]));
  });
}

type PrefabImages = {batch: PrefabExportBatch; skins?: Record<string,string>; overrides?: ReadonlyMap<string, PrefabOverrides>};
export const prefabImageChangeKey = (id:string, field:string) => id+"/image/"+(field==="image" ? "skin" : field);

export function inspectPrefab(document:GameFlowDocument,page:GameFlowPage,target:string,root:RecordNode,metadata?:PrefabMetadataReview, cellReferences: ReadonlyMap<string,CanvasReference> = new Map(), mode:PrefabSyncMode="review", images?:PrefabImages, newId = allocateElementId) {
  if (root._$id!==page.id || root._$type!==pageRootType(page)) throw new Error("目标文件的页面身份或根类型不匹配，请检查导出名称和目标文件。");
  const componentRoot=page.componentRootId ? page.nodes.find(node=>node.id===page.componentRootId && node.type==="container" && !node.parentId && !node.prefab) : undefined;
  const legacyComponentRecord=componentRoot ? children(root).find(child=>child._$id===componentRoot.id) : undefined;
  const flattenedComponentRoot=!!componentRoot && !legacyComponentRecord;
  const saved=page.prefabSync;
  const excluded = excludedPrefabNodeIds(page);
  const exportPage = prefabExportPage(page, excluded);
  const savedBase=saved?.documentId===document.documentId && saved.pageId===page.id && saved.target===target
    ? {...saved,psdId:target,nodes:saved.nodes.map(withoutLegacyVariableProperties)} : undefined;
  const known=new Map(savedBase?.nodes.map(n=>[n.layer??n.id,n]));
  const excludedRecords = new Set<RecordNode>();
  const excludedNativeIds = new Set<string>();
  const proto=prototypeNodes(exportPage,images?.overrides), originals=new Map<string,RecordNode>(), allIds=new Set<string>();
  const protoIds=new Map(proto.map(n=>[n.id,n]));
  const reserved=new Set([...protoIds.keys(),...(savedBase?.nodes.map(n=>n.id)??[])]);
  reserveDocumentElementIds(document,reserved);
  walk(root,node=>{
    if (typeof node._$id!=="string") return;
    if (allIds.has(node._$id)) throw new Error("预制体节点 ID 重复："+node._$id);
    allIds.add(node._$id);
  });
  const nativeIds=new Map<string,string>([[page.id,String(root._$id)]]), tree:SyncNode[]=[{id:page.id,name:page.name,type:"container",parent:"",text:"",frame:{...page.frame},root:true,layer:String(root._$id),properties:recordPageProperties(page,root)}];
  function read(parentRecord:RecordNode,parent:string,origin:Frame) {
    for (const child of children(parentRecord)) {
      const external=child._$id;
      const previous=typeof external==="string"?known.get(external):undefined;
      if (typeof external === "string" && excluded.has(previous?.id ?? external)) {
        excludedRecords.add(child);
        walk(child, item => { if (typeof item._$id === "string") excludedNativeIds.add(item._$id); });
        continue;
      }
      const existing=protoIds.get(previous?.id??String(external));
      const reference=typeof child._$prefab === "string";
      const type=reference ? existing?.type ?? previous?.type : child._$prefab || child._$override ? undefined : COMPONENT_TYPES.find(t=>COMPONENTS[t].laya===child._$type);
      if (!type) {
        if (existing || previous) throw new Error("已关联节点类型已改变："+child.name);
        continue;
      }
      if (typeof external!=="string" || !external) throw new Error("控件缺少稳定 ID："+child.name);
      let id=previous?.id ?? existing?.id;
      if (!id) id=/^[a-z0-9]{8}$/.test(external) && !reserved.has(external)?external:newId(reserved);
      if (originals.has(id)) throw new Error("多个预制体控件对应原型节点："+id);
      reserved.add(id); nativeIds.set(id,external); originals.set(id,child);
      const nodeType=existing?.type ?? previous?.type ?? type;
      if (!reference && COMPONENTS[nodeType].laya!==child._$type) throw new Error("控件类型已改变："+child.name);
      const defaults=makeNode(nodeType,id,0,0).frame, local={...defaults,x:0,y:0};
      for (const key of frameFields) if (typeof child[key]==="number" && Number.isFinite(child[key])) local[key]=child[key];
      const frame={...local,x:origin.x+local.x,y:origin.y+local.y};
      const name=existing?.variable ? existing.name : String(child.name??child._$type);
      const simple=free(child) && !["UIHBox","UIVBox","UIGrid","UIList"].includes(String(parentRecord._$type)) && local.width>0 && local.height>0;
      frame.width=Math.max(1,frame.width);frame.height=Math.max(1,frame.height);
      const bounds:Partial<Frame>=simple?{x:local.x,y:local.y}:{};
      if(simple && typeof child.width==="number") bounds.width=local.width;
      if(simple && typeof child.height==="number") bounds.height=local.height;
      tree.push({id,type:nodeType,name,parent,frame,text:(nodeType==="text" || nodeType==="input") && typeof child.text==="string"?child.text:"",layer:external,...bounds});
      if (!reference) read(child,id,frame);
    }
  }
  if(flattenedComponentRoot && componentRoot) {
    const defaults=makeNode(componentRoot.type,componentRoot.id,0,0).frame;
    const frame={...defaults,x:0,y:0};
    for(const key of ["width","height"] as const) if(typeof root[key]==="number" && Number.isFinite(root[key])) frame[key]=root[key] as number;
    nativeIds.set(componentRoot.id,String(root._$id));originals.set(componentRoot.id,root);
    tree.push({id:componentRoot.id,type:componentRoot.type,name:componentRoot.name,parent:"",frame,text:"",layer:String(root._$id),x:0,y:0,width:frame.width,height:frame.height});
    read(root,componentRoot.id,frame);
  } else read(root,"",{x:0,y:0,width:0,height:0});
  const logicalIds=new Map([...nativeIds].map(([id,external])=>[external,id]));
  const resolveRef=(value:unknown)=>record(value)&&typeof value._$ref==="string"?logicalIds.get(value._$ref)??null:null;
  for(const node of tree) if(!node.root) {
    const original = originals.get(node.id)!;
    const visible = excludedNativeIds.size ? { ...original } : original;
    if (excludedNativeIds.size) clearExcludedPartRefs(visible, excludedNativeIds);
    node.properties=recordNodeProperties(node.type,visible,resolveRef);
    if (images?.overrides && original._$prefab && protoIds.get(node.id)?.properties?.instanceOverrides) {
      const previous=known.get(String(original._$id))?.properties?.instanceOverrides as PrefabOverrides | undefined;
      const patches=readPrefabOverrides(original,images.overrides.get(node.id) ?? [],previous ?? []);
      node.properties.instanceOverrides=mapOverrideBindings(patches,String(original._$id),node.id,url=>images.skins?.[url] ? resourceUrl(images.skins[url]) : url);
    }
    const cell = node.properties.cellPrefab;
    if (cell && typeof cell === "object" && "uuid" in cell && typeof cell.uuid === "string") {
      const reference = cellReferences.get(cell.uuid);
      if (reference) node.properties.cellPrefab = {source:reference.source,documentId:reference.documentId,pageId:reference.pageId};
    }
  }
  const base = savedBase && { ...savedBase, nodes: savedBase.nodes.filter(node => !excluded.has(node.id) && !excludedNativeIds.has(node.layer ?? node.id)) };
  const comparison=compareTrees(proto,tree,base,true,mode!=="review");
  for (const change of comparison.changes) if (change.property==="instanceOverrides") {
    change.replacement="proto";
    if (change.suggested==="psd") change.suggested="skip";
  }
  if (mode === "review" && images) {
    const generated = new Map<string,RecordNode>();
    walk(images.batch.prefab, node => generated.set(String(node._$id), node));
    const byUrl = new Map(images.batch.images.map(image => [resourceUrl(image.path), image]));
    for (const control of exportPage.nodes) {
      const source = originals.get(control.id), output = generated.get(control.id);
      if (!source || !output || source._$prefab || output._$prefab) continue;
      for (const [slot] of nodeSlots(control)) {
        const field = slot === "image" ? "skin" : slot;
        const planned = output[field], current = source[field] ?? "";
        if (typeof planned !== "string" || typeof current !== "string" || current === planned) continue;
        const image = byUrl.get(planned);
        const path = image?.path ?? planned;
        const meta = metadata?.images[path];
        if ((meta && current === "res://"+meta.uuid) || current === path ||
            metadata?.legacyBuiltinSkins?.[current] === path) continue;
        const currentPath = images.skins?.[current] ?? (isSliceResourcePath(current) ? current : "");
        const external = !!current && !currentPath;
        const boundArt = control[slot]?.art || (image && image.description.source.documentId !== BUILTIN_SOURCE.documentId);
        if (external && !boundArt) continue;
        // A newly imported Laya control can omit its image. GameFlow supplies a prototype-only default.
        if (source[field] === undefined && !boundArt &&
            (slot === "normalSkin" && path === builtinPath("button/gray") || slot === "image" && path === builtinPath("image/default"))) continue;
        comparison.changes.push({id:control.id, key:prefabImageChangeKey(control.id,field), field:"property", property:field,
          kind:"edit", members:[control.id], suggested:external ? "skip" : undefined, prefabImage:{current:currentPath || current, planned:path}});
      }
    }
  }
  const referenceKey=(ref:CanvasReference)=>JSON.stringify([resolveCanvasSource("",ref.source),ref.documentId,ref.pageId]);
  const plannedReferences=new Set([...cellReferences.values()].map(referenceKey));
  for(const node of exportPage.nodes) {
    if(!node.prefab || !plannedReferences.has(referenceKey(node.prefab))) continue;
    const original=originals.get(node.id);
    if(!original || typeof original._$prefab==="string") continue;
    const members=syncSubtree(tree,node.id), memberIds=new Set(members);
    comparison.changes=comparison.changes.filter(change=>!memberIds.has(change.id));
    comparison.changes.push({id:node.id,key:node.id+"/reference",field:"exist",kind:"edit",members,replacement:"proto",representation:"prefab-reference",suggested:"proto"});
  }
  if(componentRoot && legacyComponentRecord) {
    const members=syncSubtree(tree,componentRoot.id), memberIds=new Set(members);
    comparison.changes=comparison.changes.filter(change=>!memberIds.has(change.id));
    comparison.changes.push({id:componentRoot.id,key:componentRoot.id+"/component-root",field:"exist",kind:"edit",members,replacement:"proto",representation:"component-root",suggested:"proto"});
  }
  if(mode==="art") {
    // Keep Laya-only settings when the source is a PSD layer tree.
    comparison.changes=comparison.changes.filter(ch=>ch.field!=="property" || ch.property==="hidden" || ch.property==="page.width" || ch.property==="page.height");
  }
  const engine=new Map<string,{name:string;value:unknown}[]>();
  const managed=new Set([...originals.values(), ...excludedRecords]);
  for(const [id,node] of [[page.id,root] as const,...originals]) {
    const extras=children(node).filter(n=>!managed.has(n)).map(value=>({name:String(value.name??value._$type??"子节点"),value}));
    if(Array.isArray(node._$comp)) for(const component of node._$comp) extras.push({name:String(component?._$type??"组件"),value:component});
    if(extras.length) engine.set(id,extras);
  }
  const excludedBaseNodes = savedBase?.nodes.filter(node => excluded.has(node.id)) ?? [];
  return {root,comparison,originals,nativeIds,allIds,target,page,exportPage,overrides:images?.overrides,excluded,excludedRecords,excludedNativeIds,excludedBaseNodes,document,engine,metadata,cellReferences,componentRoot:componentRoot ? {id:componentRoot.id,flattened:flattenedComponentRoot} : undefined};
}
export type PrefabReview = ReturnType<typeof inspectPrefab>;

function projectedPage(page:GameFlowPage,tree:SyncNode[],applyLocks:boolean,beforeTree?:SyncNode[],excluded?:ReadonlySet<string>):GameFlowPage {
  const prior=new Map(page.nodes.map(n=>[n.id,n]));
  let next=applyPrototypeTree(page,tree);
  const byId=new Map(tree.map(n=>[n.id,n]));
  const before=new Map(beforeTree?.map(n=>[n.id,n])??[]);
  const root=tree.find(n=>n.root),oldRoot=before.get(root?.id??"");
  if(root?.properties) for(const [path,value] of Object.entries(root.properties)) if(!oldRoot || !sameSyncProperty(oldRoot.properties?.[path],value)) next=applyPageProperty(next,path,value);
  return {...next,nodes:next.nodes.map(node=>{
    const n=byId.get(node.id)!,original=prior.get(node.id);
    if (original && excluded?.has(node.id)) return original;
    const frame={...node.frame};
    for(const f of frameFields) if(n[f]!==undefined) frame[f]=n[f]!;
    if(applyLocks && original && inheritedFlag(page,original,"locked") && frameFields.some(f=>frame[f]!==original.frame[f])) throw new Error("控件已锁定："+original.name);
    let result={...node,frame},old=before.get(node.id);
    if(n.properties) for(const [path,value] of Object.entries(n.properties)) if(!old || !sameSyncProperty(old.properties?.[path],value)) result=applyNodeProperty(result,path,value);
    if(applyLocks && original && inheritedFlag(page,original,"locked") && result!==node && n.properties && Object.keys(n.properties).some(path=>!sameSyncProperty(old?.properties?.[path],n.properties?.[path]))) throw new Error("控件已锁定："+original.name);
    return result;
  })};
}
export function prefabPreviewPage(review:PrefabReview,tree:SyncNode[],root:RecordNode=review.root,skins:Record<string,string>={}) {
  const raws=new Map<string,RecordNode>();
  walk(root,n=>raws.set(String(n._$id),n));
  const page=projectedPage({...review.page,nodes:[],componentRootId:undefined},tree,false);
  return {...page,
    nodes:page.nodes.map(n=>{
      const source=raws.get(review.nativeIds.get(n.id)??n.id);
      if(!source) return n;
      const result={...n};
      const slot=(key:string)=>{
        const value=source[key];
        if(typeof value!=="string")return null;
        const path=skins[value]??value;
        return isSliceResourcePath(path)?{art:{path}}:null;
      };
      if(n.type==="image") result.image=slot("skin");
      if(n.type==="button") for(const key of ["normalSkin","selectedSkin","disabledSkin"] as const) result[key]=slot(key);
      return result;
    })};
}

export type PrefabSyncMode = "review" | "push" | "pull" | "art";

function preserveExcludedNodes(page: GameFlowPage, excluded: ReadonlySet<string>, tree: SyncNode[]) {
  if (!excluded.size) return tree;
  const childrenByParent = new Map<string, SyncNode[]>();
  const retained = new Map(tree.map(node => [node.id, node]));
  for (const node of tree) {
    if (node.root) continue;
    const siblings = childrenByParent.get(node.parent) ?? [];
    siblings.push(node);
    childrenByParent.set(node.parent, siblings);
  }
  const nextSibling = new Map<string, string>();
  const removedLists = new Set(page.nodes.filter(n => n.cellPrefab && !excluded.has(n.id) && !retained.has(n.id)).map(n => n.id));
  for (const node of prototypeNodes(page).reverse()) {
    if (removedLists.has(node.parent)) continue;
    if (node.root) continue;
    if (excluded.has(node.id)) {
      if (node.parent && !retained.has(node.parent) && !excluded.has(node.parent)) {
        throw new Error("此控件下有保留在原型中的节点，不能从原型删除其父级：" + node.name);
      }
      const siblings = childrenByParent.get(node.parent) ?? [];
      const index = siblings.findIndex(item => item.id === nextSibling.get(node.parent));
      siblings.splice(index < 0 ? siblings.length : index, 0, node);
      childrenByParent.set(node.parent, siblings);
    } else if (retained.get(node.id)?.parent !== node.parent) continue;
    nextSibling.set(node.parent, node.id);
  }
  const visit = (parent: string): SyncNode[] => (childrenByParent.get(parent) ?? []).flatMap(node => [node, ...visit(node.id)]);
  return [...tree.filter(node => node.root), ...visit("")];
}

function clearExcludedPartRefs(node: RecordNode, excluded: ReadonlySet<string>) {
  const excludedRef = (value: unknown) => record(value) && typeof value._$ref === "string" && excluded.has(value._$ref);
  if (["UISlider", "UIProgressBar", "UICheckBox", "UIRadio"].includes(String(node._$type)) && excludedRef(node.skin)) delete node.skin;
  if (node._$type === "UIComboBox" && excludedRef(node.textLabel)) delete node.textLabel;
  if (node._$type === "UIRadioGroup" && Array.isArray(node.options) && node.options.some(excludedRef)) {
    if (typeof node.selectedIndex === "number" && excludedRef(node.options[node.selectedIndex])) node.selectedIndex = -1;
    node.options = node.options.map(option => excludedRef(option) ? null : option);
  }
}

export function mergePrefab(review:PrefabReview,decisions:Record<string,Decision>,batch:PrefabExportBatch,mode:PrefabSyncMode="review") {
  const {comparison:c,page,originals,nativeIds}=review;
  const trees=plannedTrees(c,decisions,mode==="review"?undefined:mode==="pull"?"psd":"proto");
  const rawIds=new Map(nativeIds);
  const exported=new Map<string,RecordNode>();
  walk(batch.prefab,node=>exported.set(String(node._$id),node));
  if(review.componentRoot) exported.set(review.componentRoot.id,batch.prefab);
  const added=new Set<string>();
  for(const node of trees.psd) if(!node.root && !originals.has(node.id)) {
    if(review.allIds.has(node.id)) throw new Error("新增控件的 ID 已在预制体内使用："+node.name);
    added.add(node.id); rawIds.set(node.id,node.id);
  }
  const kept=new Set(trees.psd.map(n=>n.id));
  const refs=new Set<string>(), neededUrls=new Set<string>();
  const imageByUrl=new Map(batch.images.map(image=>[resourceUrl(image.path),image.path]));
  function remapNew(value:unknown,key=""):unknown {
    if (Array.isArray(value)) return value.map(v=>remapNew(v));
    if (record(value)) return Object.fromEntries(Object.entries(value).map(([k,v])=>[k,remapNew(v,k)]));
    if(typeof value==="string") {
      if(key==="_$ref") {
        if(!kept.has(value)) throw new Error("新增控件引用的节点尚未同步："+value);
        return rawIds.get(value)??value;
      }
      if(["skin","normalSkin","selectedSkin","disabledSkin"].includes(key)) neededUrls.add(value);
    }
    return value;
  }
  const logicalId=new Map([...originals].map(([id,source])=>[source,id]));
  const current=new Map(c.psd.map(n=>[n.id,n]));
  const appliedImages = new Set(c.changes.filter(change => change.prefabImage && decisions[change.key] === "proto").map(change => change.key));
  const appliedOverrides = new Set(c.changes.filter(change => change.property === "instanceOverrides" && decisions[change.key] === "proto").map(change => change.id));
  const acceptedReplacements=new Set(c.changes.filter(change=>change.field==="exist" && change.replacement && decisions[change.key]===change.replacement).map(change=>change.id));
  const externalId=(id:string)=>{const external=rawIds.get(id);if(!external)throw new Error("请同时同步控件引用的节点："+id);return external;};
  function overrideImage(url:string) {
    const path=imageByUrl.get(url);
    if (!path) return url;
    neededUrls.add(url);
    const meta=review.metadata?.images[path];
    return meta ? "res://"+meta.uuid : url;
  }
  function build(n:SyncNode):RecordNode {
    const source=originals.get(n.id);
    const generated=exported.get(n.id);
    let node:RecordNode;
    if(source) {
      if (acceptedReplacements.has(n.id) && typeof generated?._$prefab === "string" && !trees.psd.some(child=>child.parent===n.id)) {
        const preserved=Object.fromEntries(Object.entries(source).filter(([key])=>!referenceManagedFields.has(key)));
        node={...preserved,...generated,_$id:source._$id};
        writePrefabOverrides(node,mapOverrideBindings(review.overrides?.get(n.id) ?? [],n.id,externalId(n.id),overrideImage));
        return node;
      }
      if (generated && source._$prefab && !generated._$prefab) {node={...source,...generated};delete node._$prefab;}
      else node={...source};
      const before=current.get(n.id)!;
      if(before.name!==n.name) node.name=n.name;
      if(before.text!==n.text) node.text=n.text;
      for(const f of frameFields) if(n[f]!==undefined && before[f]!==n[f]) node[f]=n[f];
      for(const [path,value] of Object.entries(n.properties??{})) if(!sameSyncProperty(before.properties?.[path],value)) {
        if (path === "instanceOverrides") {
          writePrefabOverrides(node,mapOverrideBindings(value as PrefabOverrides,n.id,externalId(n.id),overrideImage),before.properties?.instanceOverrides as PrefabOverrides ?? []);
        } else if (path === "cellPrefab") {
          const binding = exported.get(n.id)?.cellPrefab;
          if (binding) node.cellPrefab = binding;
          else delete node.cellPrefab;
        } else applyNodeRecordProperty(node,n.type,path,value,externalId);
      }
      for(const key of ["skin","normalSkin","selectedSkin","disabledSkin"]) {
        const planned=generated?.[key];
        if(typeof planned!=="string") continue;
        const path=imageByUrl.get(planned);
        const meta=path && review.metadata?.images[path];
        if (appliedImages.has(prefabImageChangeKey(n.id,key))) {
          node[key]=meta ? "res://"+meta.uuid : planned;
          if (path) neededUrls.add(planned);
          continue;
        }
        if(mode==="push" || mode==="art") {
          if(mode==="art" && !planned) continue;
          const desired=meta ? "res://"+meta.uuid : planned;
          if(planned && (meta && meta.changed || node[key]!==desired)) neededUrls.add(planned);
          if(planned || node[key]!==undefined) node[key]=desired;
          continue;
        }
        if(!meta) continue;
        const url="res://"+meta.uuid;
        const legacyBuiltin=review.metadata?.legacyBuiltinSkins?.[String(node[key])]===path;
        if(node[key]!==url && node[key]!==planned && node[key]!==path && !legacyBuiltin) continue;
        if(meta.changed || node[key]!==url) neededUrls.add(planned);
        node[key]=url;
      }
    } else {
      if(!generated) throw new Error("缺少待新增控件："+n.name);
      const {_$child,...fields}=generated;
      if (generated._$prefab) {
        node={...remapNew(fields) as RecordNode,...(_$child ? {_$child} : {})};
        writePrefabOverrides(node,mapOverrideBindings(review.overrides?.get(n.id) ?? [],n.id,externalId(n.id),overrideImage));
        return node;
      }
      node=remapNew(fields) as RecordNode;
    }
    if (mode !== "pull" && review.excludedNativeIds.size) clearExcludedPartRefs(node, review.excludedNativeIds);
    return node._$prefab ? node : rebuildChildren(node,n.id,source);
  }
  function rebuildChildren(node:RecordNode,parent:string,source?:RecordNode):RecordNode {
    const desired=trees.psd.filter(n=>!n.root&&n.parent===parent), desiredIds=new Set(desired.map(n=>n.id));
    const prior=source?children(source):[], staying=new Set(prior.map(n=>logicalId.get(n)).filter(id=>id && desiredIds.has(id)));
    const output:RecordNode[]=[];
    let index=0;
    // Existing slots anchor engine-only objects. Fill each surviving UI slot in the
    // selected order, placing incoming controls before their next surviving sibling.
    for(const child of prior) {
      if (mode !== "pull" && review.excludedRecords.has(child)) continue;
      const id=logicalId.get(child);
      if(!id) {output.push(child);continue;}
      if(!staying.has(id)) continue;
      while(index<desired.length) {
        const n=desired[index++];output.push(build(n));
        if(staying.has(n.id)) break;
      }
    }
    while(index<desired.length) output.push(build(desired[index++]));
    if(output.length || source?._$child!==undefined) node._$child=output;
    return node;
  }
  const plannedRoot=trees.psd.find(n=>n.root),currentRoot=c.psd.find(n=>n.root);
  const promoteComponentRoot=!!review.componentRoot && (review.componentRoot.flattened || c.changes.some(change=>change.representation==="component-root" && decisions[change.key]===change.replacement));
  let prefab:RecordNode;
  if(promoteComponentRoot && review.componentRoot) {
    const logical=trees.psd.find(node=>node.id===review.componentRoot!.id);
    if(!logical) throw new Error("组件根节点不能从预制体中删除。");
    const built=build(logical), generated=batch.prefab;
    const outerExtras=review.componentRoot.flattened ? [] : children(review.root).filter(child=>child!==originals.get(review.componentRoot!.id) &&
      (mode === "pull" || !review.excludedRecords.has(child)));
    const builtChildren=children(built);
    const {_$var: _componentVariableFlag, ...promotedFields} = built;
    prefab={...Object.fromEntries(Object.entries(review.root).filter(([key])=>!referenceManagedFields.has(key))),...promotedFields,
      "_$ver":generated._$ver??review.root._$ver,"_$id":page.id,"_$type":pageRootType(page),name:review.root.name,scriptPath:generated.scriptPath??review.root.scriptPath};
    delete prefab.x;delete prefab.y;
    if(builtChildren.length || outerExtras.length || built._$child!==undefined) prefab._$child=[...builtChildren,...outerExtras];
    else delete prefab._$child;
  } else {
    prefab=rebuildChildren({...review.root},"",review.root);
  }
  if(plannedRoot?.properties) for(const [path,value] of Object.entries(plannedRoot.properties)) if(!sameSyncProperty(currentRoot?.properties?.[path],value)) applyRootRecordProperty(prefab,path,value);
  walk(prefab,node=>{
    if (node._$type === "UIList" && node.cellPrefab && children(node).length) throw new Error("请同时移除列表的静态子项。Laya UIList 会根据渲染项生成子节点。");
  });
  const removed=new Set<string>();
  JSON.stringify(review.root,(key,value)=>{if(key==="_$id" && typeof value==="string")removed.add(value);return value;});
  JSON.stringify(prefab,(key,value)=>{
    if(typeof value==="string") {
      if(key==="_$ref")refs.add(value);
      if(key==="_$id")removed.delete(value);
    }
    return value;
  });
  for(const ref of refs) if(removed.has(ref)) throw new Error("删除将破坏现有预制体引用："+ref+"，请先移除引用或跳过删除。");
  const preservedTree=preserveExcludedNodes(page,review.excluded,trees.proto);
  const proto=mode==="push" || mode==="art" ? page : projectedPage(page,preservedTree,true,c.proto,review.excluded);
  const oldIds=new Set(page.nodes.map(n=>n.id)), incoming=new Map([...nativeIds].map(([id,external])=>[external,id]));
  const available=new Set(proto.nodes.map(n=>n.id));
  const link=(ref:unknown)=>{
    if(!record(ref) || typeof ref._$ref!=="string")return null;
    if (review.excludedNativeIds.has(ref._$ref)) return null;
    const id=incoming.get(ref._$ref);
    if(!id || !available.has(id)) throw new Error("请同时同步控件引用的节点："+ref._$ref);
    return id;
  };
  for(const n of proto.nodes) {
    if(oldIds.has(n.id)) continue;
    const source=originals.get(n.id);
    if(!source) continue;
    if(["progress","slider","checkbox","radio"].includes(n.type) && record(source.skin) && source.skin._$ref)
      n.widget={...n.widget,skinNodeId:link(source.skin)};
    if(n.type==="combo" && record(source.textLabel) && source.textLabel._$ref)
      n.widget={...n.widget,textLabelNodeId:link(source.textLabel)};
    if(n.type==="radioGroup" && Array.isArray(source.options))
      n.widget={...n.widget,optionNodeIds:source.options.map(link)};
  }
  // Capture the resolved geometry and traversal order of the page that will be saved.
  const base=coordinatedBase(review.document.documentId,page.id,review.target,c,{proto:prototypeNodes(prefabExportPage(proto),review.overrides),psd:trees.psd});
  const nodes: SyncNode[]=base.nodes.map(n=>({...n,layer:rawIds.get(n.id)??n.layer??n.id}));
  if (mode === "pull") {
    for (const n of nodes) {
      const previous=c.base?.nodes.find(old=>old.id===n.id)?.properties?.instanceOverrides;
      if (previous) n.properties={...n.properties,instanceOverrides:previous};
    }
    nodes.push(...review.excludedBaseNodes);
  }
  const prefabSync:PrefabBase={version:1,documentId:base.documentId,pageId:page.id,target:review.target,nodes};
  const activeCells = referencedCellUuids(prefab);
  const byUuid = new Map(batch.cells?.map(cell=>[cell.uuid,cell]));
  for (const uuid of activeCells) {
    const template = byUuid.get(uuid)?.prefab;
    if (!template) continue;
    for (const nested of referencedCellUuids(template)) activeCells.add(nested);
    JSON.stringify(template,(key,value)=>{
      if (["skin","normalSkin","selectedSkin","disabledSkin"].includes(key) && imageByUrl.has(value)) neededUrls.add(value);
      return value;
    });
  }
  const cells = batch.cells?.filter(cell=>activeCells.has(cell.uuid));
  const images=batch.images.filter(image=>neededUrls.has(resourceUrl(image.path))).map(image=>{
    const meta=review.metadata?.images[image.path];
    return meta ? {...image,expectedUuid:meta.uuid} : image;
  });
  const output={...batch,prefab,images,...(cells ? {cells} : {})};
  const baseChanged=baseSignature(prefabSync)!==baseSignature(page.prefabSync);
  return {page:{...proto,prefabSync},trees,batch:output,added:[...added],appliedImages,appliedOverrides,baseChanged,changed:JSON.stringify(prefab)!==JSON.stringify(review.root)};
}

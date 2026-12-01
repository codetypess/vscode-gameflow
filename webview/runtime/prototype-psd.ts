import { initializeCanvas, type Layer, type LinkedFile } from "ag-psd";
import { CANVAS_INSTANCE_LAYOUT_KEYS, type GameFlowDocument, type GameFlowNode, type GameFlowPage } from "../../shared/model";
import { defaultStyle, descendants } from "../../shared/editor-ops";
import { allocateElementId } from "../../shared/element-id";
import { prototypeLayerRef } from "../../shared/psd-prototype";
import { PSD_SLOT_MARKERS } from "../../shared/psd-slot-markers";
import { builtinImage } from "../../shared/image-slots";
import { builtinLayerGrid, builtinOrigin } from "../../shared/psd-builtin";
import { nodeSlots, resourceUuid } from "../../shared/prefab-export";
import { parsePsdBinary, patchPsdMetadata } from "../../shared/psd-binary";
import { psdComponentSource, type PsdComponentSource, type PsdLayerMeta } from "../../shared/psd-meta";
import { PSD_REFERENCED_PROTOTYPES } from "../../shared/psd-binding-source";
import { resolvePageLayout } from "../../shared/ui-layout";
import { controlHidden, remapControlReferences } from "../../shared/ui-parts";
import { layoutLabel } from "../../shared/label-text";
import { loadSliceImage } from "../psd/slice-render";
import { paintSlice } from "./paint-slice";
import { imageRenderSize } from "../../shared/image-rendering";
import { componentPsdContent, embedPsdGroup, placeComponentPsd, type ComponentPsd } from "./psd-smart-object";
import { framePolygon, mapPoint, translation } from "../../shared/ui-transform";
import { cellKey, resolveCellPage } from "../../shared/list-cell";
import type { CanvasSources } from "../../shared/canvas-references";
import type { CanvasNodeInfo } from "../../shared/canvas-instances";
import { listCellPlacement, placeListCells, type PsdCellTemplate } from "./psd-list-cells";
import { pagePsdFileName } from "../../shared/page-psd";
import type { PsdComponentInstance } from "../../shared/page-sync";
import { writeLayeredPsd } from "./write-psd";

interface PrototypePsdOptions {
  reserved?: Iterable<string>;
  previous?: readonly PsdLayerMeta[];
  sources?: CanvasSources;
  referenceDocument?: GameFlowDocument;
  preserveComponentRoot?: boolean;
  nodeInfo?: ReadonlyMap<string, CanvasNodeInfo>;
}

function componentLayers(page: GameFlowPage, children: Layer[], metadata: Map<number, PsdLayerMeta>, trackRoot = false) {
  return children.flatMap(layer => {
    const ref = metadata.get(layer.id!)?.prototype;
    if (!prototypeLayerRef(ref) || ref.nodeId !== page.componentRootId || !layer.children?.length) return [layer];
    // Positions and the composite were already computed with the root container.
    return layer.children.map(child => {
      const childMetadata = metadata.get(child.id!);
      if (trackRoot && childMetadata) childMetadata.componentRootId = ref.nodeId;
      return layer.hidden ? { ...child, hidden: true } : child;
    });
  });
}

const referencedGroupKey = JSON.stringify(["referenced-prototypes"]);
const referenceTemplateKey = (source: PsdComponentSource) => JSON.stringify(["reference-template", source.documentId, source.pageId]);

function checkPsdLayerNames(page: GameFlowPage) {
  if (page.nodes.some(node => node.name === PSD_REFERENCED_PROTOTYPES))
    throw new Error(`画板「${page.name}」中的图层「${PSD_REFERENCED_PROTOTYPES}」使用了 PSD 保留名称，请重命名后再生成。`);
}

export async function generatePrototypePsd(document: GameFlowDocument, page: GameFlowPage,
  components: ReadonlyMap<string,PsdComponentInstance> = new Map(), options: PrototypePsdOptions = {},
  componentPsds?: ReadonlyMap<string, ComponentPsd>): Promise<Uint8Array> {
  const { composite, children, linkedFiles, metadata } = await renderPrototypePsd(document, page, components, options, componentPsds);
  const layers = options.preserveComponentRoot ? children : componentLayers(page, children, metadata, true);
  const bytes = writeLayeredPsd({ width: composite.width, height: composite.height, canvas: composite, children: layers, linkedFiles });
  const raw = parsePsdBinary(bytes);
  return patchPsdMetadata(bytes, new Map(raw.layers.filter(layer => layer.nativeId !== null && metadata.has(layer.nativeId)).map(layer => [layer.key, metadata.get(layer.nativeId!)!])));
}

async function renderPrototypePsd(document: GameFlowDocument, page: GameFlowPage, components: ReadonlyMap<string,PsdComponentInstance>,
  options: PrototypePsdOptions, componentPsds?: ReadonlyMap<string, ComponentPsd>,
  templates = new Map<string, PsdCellTemplate>(), trail: string[] = []): Promise<{
  composite: HTMLCanvasElement; children: Layer[]; linkedFiles: LinkedFile[]; metadata: Map<number,PsdLayerMeta>;
}> {
  checkPsdLayerNames(page);
  if(page.frame.width>4096||page.frame.height>4096||page.frame.width*page.frame.height>8_000_000)throw new Error("生成 PSD 支持 4096 边长、800 万像素以内的画布。");
  initializeCanvas((w,h)=>{const c=window.document.createElement("canvas");c.width=w;c.height=h;return c;},(w,h)=>new ImageData(w,h));
  const layout=resolvePageLayout(page);if(layout.issues.length)throw new Error(layout.issues.map(i=>i.message).join("；"));
  const documentId=resourceUuid(document.documentId+":"+page.id+":psd"), metadata=new Map<number,PsdLayerMeta>();let nativeId=0;
  const reserved = new Set(options.reserved);
  const previous = new Map<string, string | undefined>();
  const reused = new Set<string>();
  const layerKey = (nodeId: string, slot?: string) => JSON.stringify([nodeId, slot]);
  for (const layer of options.previous ?? []) {
    reserved.add(layer.layerId);
    if (layer.documentId !== documentId) continue;
    const ref = layer.prototype;
    const componentSource = layer.referencedTemplate === true ? psdComponentSource(layer.componentSource) : undefined;
    const key = componentSource ? referenceTemplateKey(componentSource)
      : layer.referencedPrototypes === true ? referencedGroupKey
      : typeof layer.listNodeId === "string" && Number.isInteger(layer.listCellIndex)
      ? layerKey(layer.listNodeId, "cell:" + layer.listCellIndex)
      : prototypeLayerRef(ref) && ref.documentId === document.documentId && ref.pageId === page.id ? layerKey(ref.nodeId, ref.slot) : undefined;
    if (!key) continue;
    previous.set(key, previous.has(key) ? undefined : layer.layerId);
  }
  const linkedFiles = new Map<string, LinkedFile>();
  const makeCanvas=(width:number,height:number)=>{const c=window.document.createElement("canvas");c.width=Math.max(1,Math.ceil(width));c.height=Math.max(1,Math.ceil(height));return c;};
  const composite=makeCanvas(page.frame.width,page.frame.height),compositeContext=composite.getContext("2d")!;
  const identity = (key: string): PsdLayerMeta => {
    const oldId = previous.get(key);
    const layerId = oldId && !reused.has(oldId) ? oldId : allocateElementId(reserved);
    reused.add(layerId);
    return { namespace: "com.codetypes.gameflow", version: 1, documentId, layerId };
  };
  const meta = (nodeId: string, slot?: string): PsdLayerMeta => ({ ...identity(layerKey(nodeId, slot)),
    prototype: { documentId: document.documentId, pageId: page.id, nodeId, ...(slot ? { slot } : {}) } });
  const withMeta=(layer:Layer,m:PsdLayerMeta)=>{
    layer.id=++nativeId;metadata.set(layer.id,m);return layer;
  };
  const references = { referenceDocument: options.referenceDocument ?? document, sources: options.sources ?? {} };
  const referencedTemplates = new Map<string, { source: ComponentPsd; content: Awaited<ReturnType<typeof componentPsdContent>> }>();
  async function referenceContent(source: ComponentPsd) {
    const key = referenceTemplateKey(source.origin);
    const existing = referencedTemplates.get(key);
    if (existing) return existing.content;
    const content = await componentPsdContent(source);
    referencedTemplates.set(key, { source, content });
    return content;
  }
  const renderList = async (node: GameFlowNode, children: Layer[]) => {
    const ref = node.cellPrefab!;
    if ("uuid" in ref) throw new Error("未定位到列表项模板 " + ref.uuid);
    const key = cellKey(ref);
    if (trail.includes(key)) throw new Error("列表项模板循环引用：" + node.name);
    const target = resolveCellPage(references.referenceDocument, references.sources, ref);
    checkPsdLayerNames(target.page);
    const geometry = layout.nodes.get(node.id)!;
    const source = componentPsds?.get(node.id);
    const canonical = source && { page: target.page, ...await referenceContent(source) };
    const rows = page.nodes.filter(child => child.parentId === node.id);
    async function templateFor(index: number) {
      let visual = target.page, cacheKey = key;
      const row = rows[index];
      const instance = row && options.nodeInfo?.get(row.id);
      const rowReference = instance?.reference ?? row?.prefab;
      const edits = instance?.stored?.instanceEdits ?? row?.instanceEdits;
      const usesTemplate = rowReference && rowReference.pageId === target.page.id && rowReference.documentId === target.document.documentId &&
        (instance?.source ?? rowReference.source) === target.source && !edits?.overrides.length && !edits?.additions.length;
      if (canonical && (!row || usesTemplate)) return canonical;
      if (row && !row.prefab) {
        // Compose the row in template space. Normalized IDs let identical rows share one smart object.
        const members = descendants(page, row.id);
        const children = page.nodes.filter(child => members.has(child.id));
        const ids = new Map(children.map((child, i) => [child.id, "cell-" + i]));
        const nodes = children.map(child => remapControlReferences(child === row
          ? { ...child, id: ids.get(row.id)!, name: target.page.name, parentId: undefined, transform: undefined,
              frame: { ...target.page.frame, x: 0, y: 0 } }
          : { ...child, id: ids.get(child.id)!, parentId: ids.get(child.parentId!) }, ids));
        visual = { ...target.page, componentRootId: ids.get(row.id), nodes };
        cacheKey = JSON.stringify([key, nodes]);
      }
      const cached = templates.get(cacheKey);
      if (cached) return cached;
      const nested = await renderPrototypePsd(target.document, visual, new Map(), references, undefined, templates, [...trail, key]);
      const bitmap = nested.composite;
      const layers = componentLayers(visual, nested.children, nested.metadata);
      const data = writeLayeredPsd({ width: bitmap.width, height: bitmap.height, canvas: bitmap,
        children: layers, linkedFiles: nested.linkedFiles });
      const file: LinkedFile = { id: crypto.randomUUID(), name: pagePsdFileName(visual.name), type: "8BPS", data };
      const template = { page: visual, bitmap, file };
      templates.set(cacheKey, template);
      return template;
    }
    await placeListCells(node, geometry, target.page, templateFor, compositeContext, controlHidden(page, node), (layer, index, file) => {
      linkedFiles.set(file.id, file);
      children.push(withMeta(layer, { ...identity(layerKey(node.id, "cell:" + index)), listNodeId: node.id, listCellIndex: index }));
    });
  };
  const raster=async(node:GameFlowNode,slot:ReturnType<typeof nodeSlots>[number],name:string):Promise<Layer|null>=>{
    const [field,value]=slot;if(!value?.builtin&&!value?.custom)return null;const builtin=value.builtin?builtinImage(value.builtin):undefined;const image=value.custom??builtin;if(!image)throw new Error(node.name+" 的图片不存在。");
    const geometry=layout.nodes.get(node.id)!;const local=geometry.local;
    // Fill resources are authored at full size. Progress only changes how the runtime displays them.
    const {width}=imageRenderSize(page,node,layout);
    const nineGrid=builtin?.nineGrid??null;
    const source=window.document.createElement("canvas");paintSlice(source,await loadSliceImage(image.dataUri),{width:image.width,height:image.height,nineGrid},width,local.height,node.widget?.imageFit??"fill");
    const m=meta(node.id,field);m.slicing={enabled:true,name,nineGrid:builtinLayerGrid(nineGrid,source.width,source.height)};
    const pixels = source.getContext("2d")!.getImageData(0, 0, source.width, source.height);
    if(builtin)m.builtinOrigin = await builtinOrigin(builtin, width, local.height, pixels.data);
    const layer=withMeta({name,left:Math.round(geometry.matrix[4]),top:Math.round(geometry.matrix[5]),imageData:pixels,hidden:node.hidden||field==="selectedSkin"||field==="disabledSkin"||controlHidden(page,node)},m);
    if(!layer.hidden){compositeContext.save();compositeContext.transform(...geometry.matrix);compositeContext.globalAlpha=node.style?.opacity??1;compositeContext.drawImage(source,0,0,width,local.height);compositeContext.restore();}
    return layer;
  };
  const label=(node:GameFlowNode):Layer=>{
    const g=layout.nodes.get(node.id)!,c=makeCanvas(g.local.width,g.local.height),ctx=c.getContext("2d")!,style=node.style??{},widget=node.widget??{};
    const parent=page.nodes.find(n=>n.type==="combo"&&n.widget?.textLabelNodeId===node.id),content=parent?{...node,text:parent.widget?.options?.[parent.widget?.selectedIndex??-1]??""}:node;
    const measure=(text:string,s:{fontSize:number;fontWeight:number;italic:boolean},scale:number)=>{ctx.font=(s.italic?"italic ":"")+s.fontWeight+" "+s.fontSize*scale+"px Microsoft YaHei, sans-serif";return{width:ctx.measureText(text).width,height:s.fontSize*scale*1.35};};
    const textLayout=layoutLabel(content,g.local.width,g.local.height,measure),offsetY=(g.local.height-textLayout.height)*(widget.valign==="middle"?.5:widget.valign==="bottom"?1:0);
    ctx.textBaseline="middle";
    for(const line of textLayout.lines)for(const piece of line.pieces){if(!("text" in piece.run))continue;const s=piece.run.style,scale=textLayout.scale;measure("",s,scale);ctx.fillStyle=s.color;const x=(g.local.width-line.width)*(style.textAlign==="center"?.5:style.textAlign==="right"?1:0)-line.offsetX+piece.x,y=offsetY+line.y+line.height/2;if(piece.glyphs)for(const glyph of piece.glyphs)ctx.fillText(glyph.text,x+glyph.x,y);else ctx.fillText(piece.run.text,x,y);}
    const hidden=controlHidden(page,node);
    const fontSize = style.fontSize ?? defaultStyle(node.type).fontSize;
    if(!hidden){compositeContext.save();compositeContext.transform(...g.matrix);compositeContext.globalAlpha=style.opacity??1;compositeContext.drawImage(c,0,0);compositeContext.restore();}
    return withMeta({name:node.name,left:Math.round(g.matrix[4]),top:Math.round(g.matrix[5]),canvas:c,hidden,text:{text:content.text??"",transform:[...g.matrix.slice(0,4),g.matrix[4],g.matrix[5]+fontSize],style:{font:{name:"MicrosoftYaHei"},fontSize,fillColor:{r:parseInt((style.color??"#333333").slice(1,3),16)||0,g:parseInt((style.color??"#333333").slice(3,5),16)||0,b:parseInt((style.color??"#333333").slice(5,7),16)||0}},paragraphStyle:{justification:style.textAlign??"left"}}},meta(node.id));
  };
  const build=async(node:GameFlowNode):Promise<Layer>=>{
    const component = components.get(node.id);
    if (component) {
      const geometry = layout.nodes.get(node.id)!;
      const frame = { x: 0, y: 0, width: geometry.local.width, height: geometry.local.height };
      const source = componentPsds?.get(node.id);
      if (source) {
        const corners = [{ x: 0, y: 0 }, { x: frame.width, y: 0 },
          { x: frame.width, y: frame.height }, { x: 0, y: frame.height }];
        const transform = corners.map(point => mapPoint(geometry.matrix, point)).flatMap(point => [point.x, point.y]);
        const { layer, file } = await placeComponentPsd(source, transform, node.name, await referenceContent(source));
        linkedFiles.set(file.id, file);
        layer.hidden = controlHidden(page, node);
        if (!layer.hidden) compositeContext.drawImage(layer.canvas!, layer.left!, layer.top!);
        return withMeta(layer, { ...meta(node.id), componentSmartObject: true, componentSource: source.origin });
      }
      const ids = descendants(page, node.id);
      const rootLayout = Object.fromEntries(Object.entries(node.layout ?? {}).filter(([key]) => !CANVAS_INSTANCE_LAYOUT_KEYS.includes(key)));
      const nodes = page.nodes.filter(child => ids.has(child.id)).map(child => child === node
        ? { ...node, parentId: undefined, frame, transform: undefined, layout: rootLayout, hidden: false }
        : child);
      const nested = await renderPrototypePsd(document, { ...page, frame, layout: undefined, nodes }, new Map(), references, undefined, templates, trail);
      const group = { name: node.name, children: nested.children[0]?.children ?? nested.children, hidden: controlHidden(page, node) };
      const { layer, file } = await embedPsdGroup(group, component.key, pagePsdFileName(component.sourceName), frame,
        { matrix: geometry.matrix, composite: nested.composite, linkedFiles: nested.linkedFiles });
      if (!linkedFiles.has(file.id)) linkedFiles.set(file.id, file);
      if (!layer.hidden) compositeContext.drawImage(layer.canvas!, layer.left!, layer.top!);
      return withMeta(layer, { ...meta(node.id), componentSmartObject: true });
    }
    if(node.type==="text"||node.type==="input")return label(node);
    if(node.type==="image") {
      return await raster(node, ["image", node.image === undefined ? { builtin: "image/default" } : node.image], node.name)
        ?? withMeta({name:node.name,children:[]},meta(node.id));
    }
    const children:Layer[]=[];
    if(node.type==="list" && node.cellPrefab) await renderList(node, children);
    if(node.type==="button")for(const slot of nodeSlots(node)){const layer=await raster(node,slot,PSD_SLOT_MARKERS[slot[0]]);if(layer)children.push(layer);}
    if (!node.cellPrefab) for(const child of page.nodes.filter(child=>child.parentId===node.id))children.push(await build(child));
    const group = meta(node.id);
    if (node.type === "list" && node.cellPrefab) group.listCellsGenerated = true;
    return withMeta({name:node.name,opened:true,children,hidden:node.hidden},group);
  };
  const children:Layer[]=[];for(const node of page.nodes.filter(n=>!n.parentId))children.push(await build(node));
  const referencedPrototypes: Layer[] = [];
  for (const [key, { content, source }] of referencedTemplates) {
    const { file, bitmap } = content;
    const corners = framePolygon(translation(0, 0), bitmap.width, bitmap.height);
    linkedFiles.set(file.id, file);
    referencedPrototypes.push(withMeta({ name: source.prototypeName, canvas: bitmap,
      placedLayer: listCellPlacement(content, corners) }, {
      ...identity(key), referencedTemplate: true, componentSmartObject: true, componentSource: source.origin,
    }));
  }
  if (referencedPrototypes.length) children.push(withMeta({ name: PSD_REFERENCED_PROTOTYPES,
    hidden: true, opened: false, children: referencedPrototypes }, { ...identity(referencedGroupKey), referencedPrototypes: true }));
  return { composite, children, linkedFiles: [...linkedFiles.values()], metadata };
}

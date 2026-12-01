import { composeCanvasPage } from "./canvas-instances";
import { targetKey, type CanvasTarget } from "./canvas-instance-data";
import type { CanvasSources } from "./canvas-references";
import type { GameFlowDocument, GameFlowNode, GameFlowPage } from "./model";
import { applyNodeRecordProperty, prototypeNodeProperties } from "./prefab-sync-properties";
import type { SyncProperties, SyncPropertyValue } from "./page-sync";
import { excludedPrefabNodeIds } from "./prefab-node-export";
import { IMAGE_SLOT_FIELDS, type ImageSlotField } from "./image-slots";

type NativeNode = Record<string, unknown>;
export type PrefabOverrides = { path: string[]; fields: SyncProperties }[];

// A common-version comparison must also match after a field or target is removed.
function ordered(patches:PrefabOverrides):PrefabOverrides {
  const sorted=patches.map(({path,fields})=>({path,fields:Object.fromEntries(Object.keys(fields).sort().map(key=>[key,fields[key]]))}));
  return sorted.sort((a,b)=>JSON.stringify(a.path).localeCompare(JSON.stringify(b.path),"en"));
}

export function withoutLegacyVariableOverrides(patches: PrefabOverrides): PrefabOverrides {
  return patches.flatMap(({path, fields}) => {
    const {_$var: _variableFlag, ...managedFields} = fields;
    return Object.keys(managedFields).length ? [{path, fields: managedFields}] : [];
  });
}

const imageFields = new Set(["skin","normalSkin","selectedSkin","disabledSkin"]);
export function mapOverrideBindings(patches:PrefabOverrides, fromOwner:string, toOwner:string, image:(url:string)=>string):PrefabOverrides {
  function bind(value:SyncPropertyValue):SyncPropertyValue {
    if (Array.isArray(value)) return value.map(bind);
    if (value && typeof value==="object" && Array.isArray(value._$ref) && value._$ref[0]===fromOwner) return {...value,_$ref:[toOwner,...value._$ref.slice(1)]};
    return value;
  }
  return patches.map(({path,fields})=>({path,fields:Object.fromEntries(Object.entries(fields).map(([key,value])=>
    [key,imageFields.has(key) && typeof value==="string" ? image(value) : bind(value)]))}));
}

/** Canvas paths cross only prefab boundaries. Ordinary container parents are not part of Laya's ID path. */
export interface OverrideResources {
  image(node: GameFlowNode, field: ImageSlotField, owner: GameFlowNode): Promise<string>;
  cell?(node: GameFlowNode): string | undefined | Promise<string | undefined>;
  path?(owner: GameFlowNode, target: CanvasTarget): Promise<string[]>;
}
export async function collectPrefabOverrides(document: GameFlowDocument, page: GameFlowPage, sources: CanvasSources, containing: string, resources: OverrideResources) {
  const result = new Map<string, PrefabOverrides>();
  const instances = page.nodes.filter(node => node.instanceEdits?.overrides.length || node.instanceEdits?.additions.length);
  if (!instances.length) return result;
  const composition = composeCanvasPage(document, page, sources, containing);
  const excluded = excludedPrefabNodeIds(composition.page);
  const targets = new Map<string, GameFlowNode>();
  for (const node of composition.page.nodes) {
    const info = composition.info.get(node.id)!;
    if (info.ownerId) targets.set(JSON.stringify([info.ownerId, targetKey(info.target)]), node);
  }
  for (const instance of instances) {
    const edits = instance.instanceEdits!;
    if (edits.additions.length) throw new Error(instance.name + " 的实例附加了子节点，暂不支持导出此结构修改。");
    const issue = composition.errors.get(instance.id);
    if (issue) throw new Error(instance.name + "：" + issue);
    const records: PrefabOverrides = [];
    const nativePath = (target: CanvasTarget) => resources.path?.(instance,target) ?? target.path.map(part=>part.nodeId);
    const controlRef = async (id: string | null | undefined) => {
      if (!id || excluded.has(id)) return null;
      const info = composition.info.get(id);
      if (info?.ownerId !== instance.id) throw new Error(instance.name + " 的覆盖引用了实例范围外的控件。");
      return {_$ref:[instance.id,...await nativePath(info.target)]};
    };
    for (const patch of edits.overrides) {
      const node = targets.get(JSON.stringify([instance.id, targetKey(patch.target)]));
      if (!node) throw new Error(instance.name + " 的覆盖目标已失效：" + patch.target.path.at(-1)?.nodeId);
      const paths = [...Object.keys(patch.set), ...patch.unset];
      if (paths.includes("exportEnabled")) throw new Error(instance.name + " 的实例改变了节点导出结构，暂不支持此覆盖。");
      if (excluded.has(node.id)) continue;
      const properties = prototypeNodeProperties(node);
      const fields: SyncProperties = {};
      for (const path of paths) {
        if (path === "text") fields.text = node.text ?? "";
        else if (path === "name" || path === "variableName") fields.name = node.variableName ?? node.name;
        else if (path.startsWith("frame.")) {
          const key = path.slice(6) as keyof GameFlowNode["frame"];
          fields[key] = node.frame[key];
        } else if (IMAGE_SLOT_FIELDS.includes(path as ImageSlotField) || path === "sliceResource") {
          const slot = path === "sliceResource" ? "image" : path as ImageSlotField;
          fields[slot === "image" ? "skin" : slot] = await resources.image(node,slot,instance);
        } else if (path === "cellPrefab") {
          const uuid = node.cellPrefab && ("uuid" in node.cellPrefab ? node.cellPrefab.uuid : await resources.cell?.(node));
          if (node.cellPrefab && !uuid) throw new Error(node.name + " 的列表项模板尚未解析。");
          fields.cellPrefab = uuid ? {_$uuid:uuid,_$type:"Prefab"} : null;
        } else if (path === "widget.skinNodeId") fields.skin = await controlRef(node.widget?.skinNodeId);
        else if (path === "widget.textLabelNodeId") fields.textLabel = await controlRef(node.widget?.textLabelNodeId);
        else if (path === "widget.optionNodeIds") fields.options = await Promise.all((node.widget?.optionNodeIds ?? []).map(controlRef));
        else if (Object.hasOwn(properties, path)) applyNodeRecordProperty(fields, node.type, path, properties[path], id => id);
        else {
          throw new Error(instance.name + " / " + node.name + " 的属性暂不支持 Prefab 覆盖：" + path);
        }
      }
      if (Object.keys(fields).length) records.push({path:await nativePath(patch.target), fields});
    }
    if (records.length) result.set(instance.id, ordered(records));
  }
  return result;
}

function overrideId(path: string[]) { return path.length === 1 ? path[0] : path; }
function children(node: NativeNode): NativeNode[] { return Array.isArray(node._$child) ? node._$child : []; }
const keyOf = (id: unknown) => JSON.stringify(id);

/** Only take ownership of fields present in the current or previously exported patches. */
export function readPrefabOverrides(node: NativeNode, desired: PrefabOverrides, previous: PrefabOverrides): PrefabOverrides {
  const childrenById = new Map(children(node).map(child => [keyOf(child._$override), child]));
  const targets = new Map<string, {path: string[]; fields: Set<string>}>();
  for (const patch of [...desired, ...previous]) {
    const key = keyOf(overrideId(patch.path));
    const entry = targets.get(key) ?? {path:patch.path, fields:new Set<string>()};
    for (const field of Object.keys(patch.fields)) entry.fields.add(field);
    targets.set(key, entry);
  }
  const result: PrefabOverrides = [];
  for (const [key, entry] of targets) {
    const record = entry.path.length ? childrenById.get(key) : node;
    if (!record) continue;
    const fields: SyncProperties = {};
    for (const field of entry.fields) if (Object.hasOwn(record, field)) fields[field] = record[field] as SyncPropertyValue;
    if (Object.keys(fields).length) result.push({path:entry.path, fields});
  }
  return ordered(result);
}

export function writePrefabOverrides(node: NativeNode, desired: PrefabOverrides, previous: PrefabOverrides = []) {
  const output = children(node).map(child => ({...child}));
  const byId = new Map(output.filter(child => child._$override).map(child => [keyOf(child._$override), child]));
  for (const {path, fields} of previous) {
    const record = path.length ? byId.get(keyOf(overrideId(path))) : node;
    if (record) for (const field of Object.keys(fields)) delete record[field];
  }
  for (const {path, fields} of desired) {
    if (!path.length) { Object.assign(node, fields); continue; }
    const id = overrideId(path), key = keyOf(id);
    let record = byId.get(key);
    if (!record) { record = {_$override:id}; byId.set(key,record); output.push(record); }
    Object.assign(record, fields);
  }
  const kept = output.filter(child => !child._$override || Object.keys(child).length > 1);
  if (kept.length) node._$child = kept;
  else delete node._$child;
}

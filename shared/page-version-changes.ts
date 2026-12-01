import { remapDocumentElementIds } from "./document-id-migration";
import { orderedNodes } from "./editor-ops";
import type { GameFlowDocument, GameFlowNode, GameFlowPage } from "./model";
import { frameFields, prototypeTree, type Change, type Field, type SyncNode, type SyncProperties, type SyncPropertyValue } from "./page-sync";
import type { CanvasVersionPages } from "./protocol";
import { pageRootType } from "./ui-components";

function pairUnique<T extends { id: string }>(old: T[], current: T[], key: (item: T) => string | undefined, ids: Map<string, string>) {
  const unique = (items: T[]) => {
    const matches = new Map<string, string | null>();
    for (const item of items) {
      const value = key(item);
      if (value) matches.set(value, matches.has(value) ? null : item.id);
    }
    return matches;
  };
  const currentKeys = unique(current);
  const taken = new Set(ids.values());
  for (const [key, oldId] of unique(old)) {
    const newId = currentKeys.get(key);
    if (oldId && newId && !ids.has(oldId) && !taken.has(newId)) ids.set(oldId, newId);
  }
}

function nodePaths(page: GameFlowPage) {
  const byId = new Map<string, string>();
  const paths = new Map<GameFlowNode, string>();
  for (const node of orderedNodes(page)) {
    const path = (byId.get(node.parentId ?? "") ?? "") + "/" + node.name.length + ":" + node.name;
    byId.set(node.id, path);
    paths.set(node, path);
  }
  return paths;
}

export function canvasVersionPages(current: GameFlowDocument, pageId: string, baseline?: GameFlowDocument): CanvasVersionPages {
  const after = current.pages.find(page => page.id === pageId);
  if (!after) throw new Error("找不到所选画板。");
  if (!baseline || baseline.documentId !== current.documentId) return { after };
  const exact = baseline.pages.find(page => page.id === pageId);
  if (exact) return { before: exact, after };
  if (baseline.elementIdScheme || !current.elementIdScheme) return { after };

  const ids = new Map<string, string>();
  pairUnique(baseline.pages, current.pages, page => page.exportName, ids);
  pairUnique(baseline.pages, current.pages, page => page.name, ids);
  const currentPages = new Map(current.pages.map(page => [page.id, page]));
  for (const old of baseline.pages) {
    const page = currentPages.get(ids.get(old.id) ?? "");
    if (!page) continue;
    const oldPaths = nodePaths(old);
    const currentPaths = nodePaths(page);
    pairUnique(old.nodes, page.nodes, node => oldPaths.get(node) ?? currentPaths.get(node), ids);
    pairUnique(old.nodes, page.nodes, node => node.name, ids);
  }
  const aligned = remapDocumentElementIds(baseline, ids);
  return { before: aligned.pages.find(page => page.id === pageId), after };
}

function properties(data: object): SyncProperties {
  const entries: [string, SyncPropertyValue][] = [];
  const visit = (record: object, prefix: string) => {
    for (const [key, value] of Object.entries(record)) {
      const path = prefix + key;
      if (value && typeof value === "object" && !Array.isArray(value)) visit(value, path + ".");
      else if (value !== undefined) entries.push([path, value]);
    }
  };
  visit(data, "");
  return Object.assign(Object.create(null), Object.fromEntries(entries));
}

function versionTree(page: GameFlowPage): SyncNode[] {
  const { id, name, nodes, frame, kind, rootType, psdSync, prefabSync, psdImportPreview, ...pageProps } = page;
  const root: SyncNode = {
    id, name, type: "container", root: true, parent: "", text: "",
    ...frame, frame: { ...frame, x: 0, y: 0 },
    properties: properties({ ...pageProps, kind, rootType: pageRootType(page), prefabTarget: prefabSync?.target }),
  };
  const authored = new Map(nodes.map(node => [node.id, node]));
  return [root, ...prototypeTree(page, undefined, true).map(node => {
    const { id, name, parentId, text, frame, ...nodeProps } = authored.get(node.id)!;
    // Sync previews use absolute geometry, while the values reflect the authored local frame.
    return { ...node, ...frame, properties: properties(nodeProps) };
  })];
}

function same(left: SyncPropertyValue | undefined, right: SyncPropertyValue | undefined) {
  if (left === right) return true;
  if (!left || !right || typeof left !== "object" || typeof right !== "object") return false;
  const ordered = (value: unknown) => value && typeof value === "object" && !Array.isArray(value)
    ? Object.fromEntries(Object.entries(value).sort(([a], [b]) => a.localeCompare(b)))
    : value;
  return JSON.stringify(left, (_key, value) => ordered(value)) === JSON.stringify(right, (_key, value) => ordered(value));
}

function commonSiblingOrder(tree: SyncNode[], other: ReadonlyMap<string, SyncNode>) {
  const counts = new Map<string, number>();
  const order = new Map<string, number>();
  for (const node of tree) {
    if (node.root || other.get(node.id)?.parent !== node.parent) continue;
    const position = counts.get(node.parent) ?? 0;
    order.set(node.id, position);
    counts.set(node.parent, position + 1);
  }
  return order;
}

export function compareCanvasVersions({ before, after }: CanvasVersionPages) {
  const old = before ? versionTree(before) : [];
  const current = versionTree(after);
  const oldById = new Map(old.map(node => [node.id, node]));
  const currentById = new Map(current.map(node => [node.id, node]));
  const nodes = new Map([...currentById, ...old.filter(node => !currentById.has(node.id)).map(node => [node.id, node] as const)]);
  const oldOrder = commonSiblingOrder(old, currentById);
  const currentOrder = commonSiblingOrder(current, oldById);
  const changes: Change[] = [];
  for (const id of nodes.keys()) {
    const previous = oldById.get(id);
    const next = currentById.get(id);
    if (!previous || !next) {
      changes.push({ key: id + "/exist", id, field: "exist", kind: previous ? "delete" : "add", members: [id] });
      continue;
    }
    const edit = (field: Field, property?: string) => {
      changes.push({ key: JSON.stringify([id, field, property]), id, field, property, kind: "edit", members: [id] });
    };
    for (const field of ["name", "text", "parent", ...frameFields] as const) {
      if (previous[field] !== next[field]) edit(field);
    }
    if (oldOrder.get(id) !== currentOrder.get(id)) edit("order");
    const paths = new Set([...Object.keys(previous.properties ?? {}), ...Object.keys(next.properties ?? {})]);
    for (const path of paths) {
      if (!same(previous.properties?.[path], next.properties?.[path])) edit("property", path);
    }
  }
  return { old, current, nodes, changes };
}

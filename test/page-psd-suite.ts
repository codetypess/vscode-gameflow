import assert from "node:assert/strict";
import type * as vscode from "vscode";
import { createDefaultGameFlowDocument, isPagePsdBinding, isPagePsdSource, parseGameFlowDocument, serializeGameFlowDocument, validateGameFlowDocument, type GameFlowPage } from "../shared/model";
import { bindPagePsd, pagePsdKey, unbindPagePsd } from "../shared/page-psd";
import { isWebviewToHostMessage } from "../shared/protocol";
import { effectiveExportName, makeSliceExportBatch } from "../shared/psd-export";
import type { PsdAsset, PsdLayer } from "../shared/psd-meta";
import { makeNode } from "../shared/editor-ops";
import { applyPrototypeTree, prototypeTree, psdTree, comparePagePsd, compareTrees, coordinatedBase, plannedTrees } from "../shared/page-sync";
import { boundPagePsdId, PagePsdController, PagePsdWatcher, rebasePagePsds } from "../src/page-psd-controller";
import type { PsdEditorProvider } from "../src/psd-editor-provider";
import type { WorkbenchDocument } from "../src/workbench-document";
import { FileSystemError, referenceHost, Uri, workspace, TestTextDocument } from "./vscode-reference-host";
import { bytesHash } from "../src/psd-document-model";
import { parsePsdBinary, patchPsdMetadata } from "../shared/psd-binary";
import { makeSidecar, sidecarName } from "../shared/psd-meta";
import { pagePsdFixture } from "./page-psd-fixture";
import { writePsdUint8Array, type Layer } from "ag-psd";
import { readEmbeddedPsd } from "../shared/psd-smart-object-binding";
const tests: { name: string; run: () => void | Promise<void> }[] = [];
const test = (name: string, run: () => void | Promise<void>) => tests.push({ name, run });
export const pagePsdTests = tests;
test("workbench PSD identity uses unique whole-file bindings and the owner's filesystem path rules", () => {
  const { document, page } = fixture();
  const owner = new Uri("/d:/design/canvas/main.gameflow.json") as unknown as vscode.Uri;
  const target = new Uri("/D:/design/art/main.psd") as unknown as vscode.Uri;
  const bound = (source: string, documentId = "art") => ({ ...page, artPsd: { source, documentId } });
  const id = (pages: GameFlowPage[]) => boundPagePsdId({ ...document, pages }, owner, target);
  assert.equal(id([bound("../art/main.psd"), bound("../ART/Main.psd")]), "art");
  assert.equal(id([bound("../art/main.psd#智能对象", "child")]), undefined);
  assert.equal(id([bound("../art/main.psd"), bound("../art/main.psd#智能对象", "child")]), "art");
  assert.equal(id([bound("../art/main.psd"), bound("../art/main.psd", "conflicting")]), undefined);
  assert.equal(id([bound("other.psd"), { ...page, artPsd: undefined }]), undefined);
  const remoteOwner = new Uri("/design/canvas/main.gameflow.json"), remoteTarget = new Uri("/design/art/main.psd");
  remoteOwner.scheme = remoteTarget.scheme = "vscode-remote";
  const resolve = (source: string) => boundPagePsdId({ ...document, pages: [bound(source)] },
    remoteOwner as unknown as vscode.Uri, remoteTarget as unknown as vscode.Uri);
  assert.equal(resolve("../art/main.psd"), "art");
  assert.equal(resolve("../ART/Main.psd"), undefined);
});
test("bound artwork notifications follow files through replacement, rebinding and hidden panels", () => {
  referenceHost.reset();
  const { page } = fixture();
  const messages: unknown[] = [];
  let viewChanged = () => {};
  const panel = { visible: false, webview: { postMessage: (message: unknown) => messages.push(message) },
    onDidChangeViewState(fn: () => void) { viewChanged = fn; return { dispose() { viewChanged = () => {}; } }; } };
  const watch = new PagePsdWatcher(new Uri("/layouts/main.gameflow.json") as unknown as vscode.Uri, panel as unknown as vscode.WebviewPanel);
  const bind = (source: string) => ({ ...page, artPsd: { source, documentId: "same-id" } });
  watch.update([bind("../art/a[2].psd#组/智能对象"), bind("../art/b.psd")]);
  assert.equal(referenceHost.watchers.length, 1);
  const folder = referenceHost.watchers[0], a = new Uri("/art/a[2].psd");
  folder.change.fire(a); folder.delete.fire(a); folder.create.fire(a);
  folder.change.fire(new Uri("/art/unrelated.psd"));
  viewChanged();
  assert.deepEqual(messages, []);
  panel.visible = true; viewChanged();
  assert.deepEqual(messages, [{ type: "pagePsdChanged", sources: ["../art/a[2].psd#组/智能对象"] }]);
  folder.change.fire(a);
  watch.update([bind("new.psd")]);
  assert.ok(folder.disposed); viewChanged();
  assert.equal(messages.length, 1);
  const current = referenceHost.watchers[1];
  current.create.fire(new Uri("/layouts/new.psd")); viewChanged();
  assert.deepEqual(messages[1], { type: "pagePsdChanged", sources: ["new.psd"] });
  watch.dispose();
  assert.ok(current.disposed);
});
test("property sync suggests a source only for an agreed, recorded value",()=>{
  const {page}=fixture();
  const [node]=prototypeTree(page);
  const old={...node,properties:{enabled:false,count:0,label:"",link:null,deferred:false},undecided:["property:deferred"]};
  const base={version:1 as const,documentId:"doc",pageId:page.id,psdId:"target",nodes:[old]};
  const right={...node,properties:{...old.properties,enabled:true,count:1,label:"new",link:"target",deferred:true,added:3}};
  const comparison=compareTrees([old],[right],base);
  const suggestions=Object.fromEntries(comparison.changes.map(change=>[change.property,change.suggested]));
  assert.deepEqual(suggestions,{enabled:"psd",count:"psd",label:"psd",link:"psd",deferred:undefined,added:undefined});
});
test("sync ignores skin sublayers and pixel geometry while tracking text and subtree deletions",()=>{
  const {page,asset,document}=fixture();
  const [button]=prototypeTree(page);
  const art={...button,layer:"button-layer",frame:{...button.frame,x:200,width:300}};
  const proto=[button], psd=[art];
  const base=coordinatedBase(document.documentId,page.id,asset.documentId,compareTrees(proto,psd),{proto,psd});
  assert.deepEqual(compareTrees(proto,psd,base).changes,[]);
  assert.equal(compareTrees(proto,[],base).changes[0].kind,"delete");
  assert.deepEqual(psdTree(document.documentId,page,asset,()=>{throw Error("art layer treated as a control");}),[]);
});
test("skipping an initial text disagreement does not assign it to one side on reopen",()=>{
  const {page}=fixture();
  const left={...prototypeTree(page)[0],type:"text" as const,text:"left"};
  const proto=[left], psd=[{...left,text:"right"}];
  const c=compareTrees(proto,psd), trees=plannedTrees(c,{[left.id+"/text"]:"skip"});
  const base=coordinatedBase("d",page.id,"a",c,trees);
  assert.equal(compareTrees(proto,psd,base).changes[0].suggested,undefined);
});

test("first sync of a bound plain PSD matches unique full control paths and records stable identities", () => {
  const { page, asset, document } = fixture();
  page.artPsd = { source: asset.name, documentId: asset.documentId };
  const root = { ...makeNode("container", "root", 0, 0), name: "主界面" };
  const left = { ...makeNode("container", "left", 0, 0), name: "左栏", parentId: root.id };
  const right = { ...makeNode("container", "right", 0, 0), name: "右栏", parentId: root.id };
  const label = { ...makeNode("text", "label", 0, 0), name: "标题", text: "原文", parentId: left.id };
  const other = { ...label, id: "other", parentId: right.id };
  const image = { ...makeNode("image", "icon", 0, 0), name: "图标", parentId: root.id };
  page.nodes = [root, image, right, other, left, label];
  const layer = (key: number, node: typeof page.nodes[number], parentKey: number | null): PsdLayer => ({
    ...asset.layers[0], key, nativeId: key + 1, parentKey, name: node.name, group: node.type === "container",
    text: node.type === "text", textContent: node.text,
    metadata: { namespace: "com.codetypes.gameflow", version: 1, documentId: asset.documentId, layerId: "plain-" + key }
  });
  asset.layers = [layer(0, root, null), layer(1, left, 0), layer(2, label, 1), layer(3, right, 0), layer(4, other, 3), layer(5, image, 0)];
  const tree = () => psdTree(document.documentId, page, asset, l => "new-" + l.key);
  const proto = prototypeTree(page);
  const original = tree();
  assert.deepEqual(new Set(original.map(n => n.id)), new Set(page.nodes.map(n => n.id)));
  assert.deepEqual(compareTrees(proto, original).changes, []);
  asset.layers[2].textContent = "美术文案";
  assert.deepEqual(compareTrees(proto, tree()).changes.map(c => [c.id, c.field]), [[label.id, "text"]]);
  asset.layers[2].textContent = label.text;
  page.psdSync = coordinatedBase(document.documentId, page.id, asset.documentId, compareTrees(proto, original), { proto, psd: original });
  asset.layers[2].name = "改名后";
  assert.deepEqual(compareTrees(proto, tree(), page.psdSync).changes.map(c => [c.id, c.field]), [[label.id, "name"]]);
  asset.layers[2] = { ...asset.layers[2], name: label.name, metadata: { ...asset.layers[2].metadata, layerId: "replacement" } };
  assert(!tree().some(n => n.id === label.id), "a new same-path layer cannot replace a recorded layer identity");
  page.psdSync = undefined;
  asset.layers[2].group = true;
  asset.layers[2].text = false;
  assert(!tree().some(n => n.id === label.id), "a group cannot impersonate a text control");
  asset.layers[2].group = false;
  asset.layers[2].text = true;
  asset.layers.push({ ...asset.layers[2], key: 6, nativeId: 7, metadata: { ...asset.layers[2].metadata, layerId: "duplicate" } });
  assert(!tree().some(n => n.id === label.id), "a duplicated PSD path requires explicit pairing");
  assert(tree().some(n => n.id === other.id), "an equal leaf name under another parent stays independent");
  asset.layers.pop();
  page.nodes.push({ ...label, id: "duplicate-prototype" });
  assert(!tree().some(n => n.id === label.id || n.id === "duplicate-prototype"), "a duplicated prototype path must not be guessed");
  page.nodes.pop();
  page.artPsd = { source: "other.psd", documentId: "other" };
  assert.deepEqual(tree(), [], "an unrelated PSD cannot establish same-path identities");
});

test("plain imported nodes preserve type suffixes and explicitly authored slot branches", () => {
  const { page, asset, document } = fixture();
  page.artPsd = { source: asset.name, documentId: asset.documentId };
  const root = { ...makeNode("container", "root", 0, 0), name: "按钮 (UIButton)" };
  const slot = { ...makeNode("container", "slot", 0, 0), name: "@normal", parentId: root.id };
  const image = { ...makeNode("image", "image", 0, 0), name: "图标 (UIImage)", parentId: slot.id };
  page.nodes = [root, slot, image];
  asset.layers = page.nodes.map((node, key) => ({ ...asset.layers[0], key, nativeId: key + 1,
    parentKey: key ? key - 1 : null, name: node.name, group: node.type === "container",
    metadata: { namespace: "com.codetypes.gameflow", version: 1, documentId: asset.documentId, layerId: "raw-" + key } }));
  const build = () => psdTree(document.documentId, page, asset, () => assert.fail("existing imported nodes must not be duplicated"));
  const proto = prototypeTree(page), art = build();
  assert.deepEqual(compareTrees(proto, art).changes, []);
  page.psdSync = coordinatedBase(document.documentId, page.id, asset.documentId, compareTrees(proto, art), { proto, psd: art });
  assert.deepEqual(compareTrees(proto, build(), page.psdSync).changes, []);
});

test("PSD sync adopts untagged root and container text while excluding decorative branches", () => {
  const { page, asset, document } = fixture();
  const box = { ...makeNode("container", "box", 0, 0), frame: { x: 10, y: 20, width: 160, height: 100 } };
  page.nodes = [box];
  const layer = (key: number, parentKey: number | null, name: string, group = false): PsdLayer => ({
    ...asset.layers[0], key, nativeId: key, parentKey, name, group, left: 32, top: 54,
    text: !group, textContent: group ? undefined : "正文 " + key, identityOrigin: "new",
    metadata: { namespace: "com.codetypes.gameflow", version: 1, documentId: asset.documentId, layerId: "temp-" + key }
  });
  const container = layer(1, null, box.name, true);
  container.metadata.prototype = { documentId: document.documentId, pageId: page.id, nodeId: box.id };
  asset.layers = [container];
  const proto = prototypeTree(page);
  const build = (current: GameFlowPage) => psdTree(document.documentId, current, asset, item => "label-" + item.key);
  const original = build(page);
  page.psdSync = coordinatedBase(document.documentId, page.id, asset.documentId, compareTrees(proto, original), { proto, psd: original });
  asset.layers.push(layer(2, null, "标题"), layer(3, 1, "标题"), layer(4, 1, "@normal", true), layer(5, 4, "皮肤文案"),
    layer(6, null, "装饰", true), layer(7, 6, "水印"));
  const comparison = compareTrees(proto, build(page), page.psdSync);
  assert.deepEqual(comparison.changes.map(ch => [ch.id, ch.kind, ch.suggested]), [
    ["label-2", "add", "psd"], ["label-3", "add", "psd"]
  ]);
  assert.deepEqual(plannedTrees(comparison, {}).proto.map(n => n.id), [box.id]);
  const trees = plannedTrees(comparison, Object.fromEntries(comparison.changes.map(ch => [ch.key, "psd"])));
  const next = applyPrototypeTree(page, trees.proto);
  assert.deepEqual(next.nodes.filter(n => n.type === "text").map(n => [n.parentId, n.text, n.frame.x, n.frame.y]), [
    [undefined, "正文 2", 32, 54], [box.id, "正文 3", 22, 34]
  ]);
  next.psdSync = coordinatedBase(document.documentId, page.id, asset.documentId, comparison, trees);
  const reread = () => psdTree(document.documentId, next, asset, () => assert.fail("mapped text was imported twice"));
  asset.layers = asset.layers.map(item => ({ ...item, metadata: { ...item.metadata, layerId: "reread-" + item.key } }));
  assert.deepEqual(compareTrees(prototypeTree(next), reread(), next.psdSync).changes, []);
  asset.sourceHash = "1".repeat(64);
  asset.layers[1].textContent = "改过的文案";
  assert.deepEqual(compareTrees(prototypeTree(next), reread(), next.psdSync).changes.map(ch => [ch.id, ch.field, ch.suggested]),
    [["label-2", "text", "psd"]]);
});

test("PSD pull detects a font-size-only edit and imports new text in the scaled parent's local units", () => {
  const { page, asset, document } = fixture();
  const box = { ...makeNode("container", "box", 0, 0), transform: { scaleX: 2, scaleY: 2 } };
  const input = { ...makeNode("input", "input", 0, 0), parentId: box.id, text: "相同文案",
    style: { fontSize: 12, color: "#336699", italic: true } };
  page.nodes = [box, input];
  const layer = (key: number, nodeId: string, name: string, textFontSize?: number): PsdLayer => ({
    ...asset.layers[0], key, parentKey: key ? 0 : null, group: !key, name, text: !!key,
    textContent: key ? input.text : undefined, textFontSize,
    metadata: { ...asset.layers[0].metadata, layerId: "layer-" + key, prototype: { documentId: document.documentId, pageId: page.id, nodeId } }
  });
  asset.layers = [layer(0, box.id, box.name), layer(1, input.id, input.name, 68)];
  const compare = (current: GameFlowPage, source?: "proto" | "psd") => comparePagePsd(current, prototypeTree(current),
    psdTree(document.documentId, current, asset, () => "newlabel"), asset, current.psdSync, source);
  const comparison = compare(page);
  assert.deepEqual(comparison.changes.map(ch => [ch.id, ch.property]), [[input.id, "style.fontSize"]]);
  assert.deepEqual(compare(page, "psd").changes, comparison.changes);
  assert.deepEqual(compare(page, "proto").changes, []);
  const added = layer(2, "newlabel", "版本号", 54);
  delete added.metadata.prototype;
  asset.layers.push(added);
  const all = compare(page);
  const plan = plannedTrees(all, Object.fromEntries(all.changes.map(ch => [ch.key, "psd"])), "psd");
  const next = applyPrototypeTree(page, plan.proto, undefined, "psd");
  assert.deepEqual(next.nodes.find(n => n.id === input.id)?.style, { ...input.style, fontSize: 34 });
  assert.equal(next.nodes.find(n => n.id === "newlabel")?.style?.fontSize, 27);
  next.psdSync = coordinatedBase(document.documentId, page.id, asset.documentId, all, plan);
  assert.deepEqual(compare(next).changes, []);
  asset.layers[1].textFontSize = undefined;
  assert.deepEqual(compare(next).changes, []);
});

test("anonymous text without a unique native ID is only paired by position for identical PSD bytes", () => {
  const { page, asset, document } = fixture();
  page.nodes = [];
  const untagged = { ...asset.layers[0], identityOrigin: "new" as const, text: true, textContent: "公告" };
  asset.layers = [null, 10, 10].map((nativeId, key) => ({ ...untagged, key, nativeId,
    metadata: { ...untagged.metadata, prototype: undefined, layerId: "temp-" + key } }));
  const art = psdTree(document.documentId, page, asset, item => "text-" + item.key);
  const next = applyPrototypeTree(page, art);
  const proto = prototypeTree(next);
  next.psdSync = coordinatedBase(document.documentId, page.id, asset.documentId, compareTrees(proto, art), { proto, psd: art });
  asset.layers = asset.layers.map(item => ({ ...item, metadata: { ...item.metadata, layerId: "fresh-" + item.key } }));
  const compare = () => compareTrees(proto, psdTree(document.documentId, next, asset, item => "other-" + item.key), next.psdSync);
  assert.deepEqual(compare().changes, []);
  asset.sourceHash = "1".repeat(64);
  assert.deepEqual(compare().changes.map(ch => ch.kind).sort(), ["add", "add", "add", "delete", "delete", "delete"]);
});
function fixture() {
  const page: GameFlowPage = { id: "page", name: "登录", kind: "screen", frame: { x: 0, y: 0, width: 320, height: 240 }, nodes: [makeNode("button", "button", 0, 0)] };
  const document = { ...createDefaultGameFlowDocument("prototype"), pages: [page], interactions: [] };
  const asset: PsdAsset = { name: "login.psd", documentId: "art", sourceHash: "0".repeat(64), hasEmbeddedIdentity: true, width: 320, height: 240, preview: "", layers: [{ key: 0, nativeId: 1, parentKey: null, name: "改过名字", group: false, left: 0, top: 0, width: 100, height: 40, hidden: false, identityOrigin: "embedded", metadata: { namespace: "com.codetypes.gameflow", version: 1, documentId: "art", layerId: "normal", prototype: { documentId: document.documentId, pageId: page.id, nodeId: "button", slot: "normalSkin" } }, config: { enabled: true, name: "normal", exportName: "confirm", nineGrid: null } }] };
  return { page, document, asset };
}
test("page PSD bindings persist independently and reject absolute or malformed sources", () => {
  const f = fixture();
  for (const source of ["login.psd", "../art/登录.psd", "layouts/menu.PSD", "login.psd#组/对象~2/%2F%23"]) assert.ok(isPagePsdSource(source));
  for (const source of ["", "/art/a.psd", "C:/art/a.psd", "a\\b.psd", "file:///a.psd", "a.png", "a.psd\n",
    "a.psd#", "a.psd#/对象", "a.psd#组//对象", "a.psd#组/../对象", "a.psd#组/对象#", "a.psd#坏%2"]) assert.equal(isPagePsdSource(source), false, source);
  for (const binding of [null, { source: "a.psd" }, { source: "a.psd", documentId: " " }, { source: "a.psd", documentId: "a", extra: true }]) assert.equal(isPagePsdBinding(binding), false);
  f.page.artPsd = { source: "../art/login.psd", documentId: "art" };
  f.document.pages.push({ ...f.page, id: "other", nodes: [], artPsd: { source: "menu.psd", documentId: "menu" } });
  assert.deepEqual(parseGameFlowDocument(serializeGameFlowDocument(f.document)).pages.map(p => p.artPsd), f.document.pages.map(p => p.artPsd));
  assert.equal(validateGameFlowDocument({ ...f.document, pages: [{ ...f.page, artPsd: { source: "/wrong.psd", documentId: "art" } }] }).ok, false);
});
test("explicit binding maps stable slots, preserves builtins and does not guess another page", () => {
  const f = fixture(), bound = bindPagePsd(f.page, f.document.documentId, "art/login.psd", f.asset);
  assert.equal(bound.artPsd?.source, "art/login.psd"); assert.equal(bound.nodes[0].normalSkin?.builtin, "button/gray");
  assert.equal(bound.nodes[0].normalSkin?.art?.source?.documentId, "art");
  const other = bindPagePsd({ ...f.page, id: "other" }, f.document.documentId, "art/login.psd", f.asset);
  assert.equal(other.nodes[0].normalSkin?.art, undefined); assert.equal(other.artPsd?.documentId, "art");
  const replacement = bindPagePsd(bound, f.document.documentId, "new.psd", { ...f.asset, documentId: "new", layers: [] });
  assert.equal(replacement.nodes[0].normalSkin?.art, undefined); assert.equal(replacement.nodes[0].normalSkin?.builtin, "button/gray");
  assert.deepEqual(bindPagePsd(bound, f.document.documentId, "moved.psd", { ...f.asset, layers: [] }).nodes, f.page.nodes, "removed layers release their derived slots");
});
test("detaching a page PSD clears only its own art and preserves prototype images and instance data", () => {
  const { page, document, asset } = fixture();
  const bound = bindPagePsd(page, document.documentId, "login.psd", asset);
  const art = bound.nodes[0].normalSkin!.art!;
  const custom = { id: "0".repeat(64), name: "icon.png", width: 1, height: 1,
    dataUri: "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aX1sAAAAASUVORK5CYII=" };
  const independent = { art: { ...art, source: { documentId: "other", layerId: "normal" } } };
  bound.psdSync = { version: 1, documentId: document.documentId, pageId: page.id, psdId: asset.documentId, nodes: [] };
  bound.prefabSync = { version: 1, documentId: document.documentId, pageId: page.id, target: "ui/login.lh", nodes: [] };
  bound.nodes[0].selectedSkin = { art, custom };
  bound.nodes[0].disabledSkin = independent;
  const imported = { ...makeNode("image", "imported", 0, 0), imageData: custom.dataUri, image: { art } };
  const target = { path: [] };
  const instance = { ...makeNode("container", "instance", 0, 0), prefab: { source: "source.gameflow.json", documentId: "source", pageId: "template" },
    instanceEdits: { additions: [{ parent: target, node: imported }], overrides: [{ target, set: { image: { art }, text: "local" }, unset: [] }] } };
  bound.nodes.push(instance);
  const before = structuredClone(bound);
  const next = unbindPagePsd(bound);
  assert.equal(next.artPsd, undefined);
  assert.equal(next.psdSync, undefined);
  assert.deepEqual(next.prefabSync, bound.prefabSync);
  assert.deepEqual(next.nodes[0].normalSkin, page.nodes[0].normalSkin);
  assert.deepEqual(next.nodes[0].selectedSkin, { custom });
  assert.deepEqual(next.nodes[0].disabledSkin, independent);
  assert.deepEqual(next.nodes[1].instanceEdits?.overrides[0].set, { text: "local" });
  const addition = next.nodes[1].instanceEdits!.additions[0].node;
  assert.equal(addition.image, undefined);
  assert.equal(addition.imageData, imported.imageData);
  assert.deepEqual(bound, before);
  assert.equal(unbindPagePsd(next), next);
});
test("composite artwork binds a button state as a single image and hides its internal slots", () => {
  const { page, asset, document } = fixture();
  const state = asset.layers[0];
  state.group = true;
  state.name = "@normal";
  state.config.composite = true;
  state.parentKey = 1;
  const button = { ...state, key: 1, parentKey: null, name: page.nodes[0].name,
    metadata: { ...state.metadata, layerId: "button-layer", prototype: { documentId: document.documentId, pageId: page.id, nodeId: "button" } },
    config: { ...state.config, composite: false, enabled: false } };
  const detail = { ...state, key: 2, group: false, parentKey: state.key, name: "高光",
    metadata: { ...state.metadata, layerId: "highlight" } };
  asset.layers = [button, state, detail];
  const bind = () => bindPagePsd(page, document.documentId, "art/login.psd", asset);
  assert.equal(bind().nodes[0].normalSkin?.art?.source?.layerId, state.metadata.layerId);
  assert.deepEqual(psdTree(document.documentId, page, asset, l => l.name).map(node => node.id), ["button"]);
  state.config.composite = false;
  assert.throws(bind, /多个 PSD 图层/);
});
test("public PSD groups resolve direct state and image markers, without prototype metadata", () => {
  const { document, page, asset } = fixture();
  const button = { ...page.nodes[0], name: "登录按钮" };
  const icon = { ...makeNode("image", "icon", 0, 0), name: "头像" };
  page.nodes = [button, icon];
  const layer = (key: number, parentKey: number | null, name: string, group = false): PsdLayer => ({
    ...asset.layers[0], key, parentKey, name, group, image: "data:image/png;base64,AAAA",
    config: { enabled: !group, name, nineGrid: null },
    metadata: { namespace: "com.codetypes.gameflow", version: 1, documentId: asset.documentId, layerId: String(key) }
  });
  const normal = layer(2, 1, "@normal"), selected = layer(3, 1, "@selected"), image = layer(5, 4, "@image");
  selected.config.exportName = "CUSTOM_SELECTED";
  asset.layers = [layer(1, null, button.name, true), normal, selected, layer(4, null, icon.name, true), image];
  const bind = () => bindPagePsd(page, document.documentId, asset.name, asset);
  const bound = bind();
  assert.equal(bound.nodes[0].normalSkin?.art?.path, "unclassified/login_dlan_normal.png");
  assert.equal(bound.nodes[0].selectedSkin?.art?.path, "unclassified/login_dlan_selected.png");
  assert.equal(bound.nodes[0].disabledSkin, undefined);
  assert.equal(bound.nodes[1].image?.art?.path, "unclassified/login_tx.png");
  asset.atlasName = "Menu";
  assert.equal(bind().nodes[0].normalSkin?.art?.path, "unclassified/menu_dlan_normal.png");
  normal.config.shared = true;
  assert.equal(bind().nodes[0].normalSkin?.art?.path, "shared/dlan_normal.png");
  normal.config.shared = false;
  asset.layers.push(layer(6, null, "退出按钮", true), layer(7, 6, "@normal"));
  const ordinary = layer(9, null, "普通切图");
  ordinary.config.exportName = "custom_image";
  asset.layers.push(ordinary);
  const batch = makeSliceExportBatch(asset);
  assert.equal(effectiveExportName(asset, normal), "menu_dlan_normal");
  assert.equal(bind().nodes[0].normalSkin?.art?.path, "unclassified/menu_dlan_normal.png");
  assert.ok(batch.items.some(item => item.name === "menu_dlan_selected"));
  assert.ok(batch.items.some(item => item.name === "menu_custom_image"));
  assert.ok(batch.items.some(item => item.name === "menu_tcan_normal"));
  asset.layers.push(layer(8, 1, "@normal"));
  assert.throws(bind, /登录按钮.*@normal.*多个 PSD 图层/);
  asset.layers.pop();
  page.nodes.push({ ...button, id: "second" });
  assert.throws(bind, /多个同路径控件/);
});
test("button state export and page binding follow the parent group's custom export name", () => {
  const { asset, page, document } = fixture();
  const base = asset.layers[0];
  page.nodes[0].name = "Expedition";
  const owner: PsdLayer = {
    ...base, name: page.nodes[0].name, group: true,
    metadata: { ...base.metadata, layerId: "button-owner", variableName: "startButton" },
    config: { enabled: false, name: page.nodes[0].name, exportName: "BTN_Launch_Expedition", nineGrid: null }
  };
  const states = ["normal", "selected", "disabled"] as const;
  asset.layers = [owner, ...states.map((state, index) => ({
    ...base, key: index + 1, parentKey: owner.key, name: `@${state}`, image: "data:image/png;base64,AAAA",
    metadata: { ...base.metadata, layerId: state },
    config: { enabled: true, name: `@${state}`, exportName: "old_override", nineGrid: null }
  }))];
  const assertNames = (button: string) => {
    const groupName = `login_${button}`;
    assert.equal(effectiveExportName(asset, owner), groupName);
    const names = states.map(state => `${groupName}_${state}`);
    assert.deepEqual(makeSliceExportBatch(asset).items.map(item => item.name), names);
    const node = bindPagePsd(page, document.documentId, asset.name, asset).nodes[0];
    assert.deepEqual([node.normalSkin, node.selectedSkin, node.disabledSkin].map(slot => slot?.art?.path),
      names.map(name => `unclassified/${name}.png`));
  };
  assertNames("launch_expedition");
  owner.config.exportName = "continue";
  assertNames("continue");
  owner.config.variableName = "login_special";
  assertNames("login_special");
  owner.config.variableName = "btn_manual";
  assertNames("btn_manual");
  asset.layers[1].config.variableName = "ignored_child";
  assertNames("btn_manual");
  owner.config.variableName = "";
  assertNames("expedition");
  owner.name = "Journey";
  page.nodes[0].name = owner.name;
  assertNames("journey");
});

test("shared PSD image markers use the parent variable across atlas changes", () => {
  const { asset } = fixture(), base = asset.layers[0];
  const owner: PsdLayer = { ...base, group: true, name: "头像 (UIImage)", config: { ...base.config, enabled: false, exportName: undefined, variableName: "portrait" } };
  const image: PsdLayer = { ...base, key: 1, parentKey: owner.key, name: "@image", image: "data:image/png;base64,AAAA", metadata: { ...base.metadata, layerId: "portrait-image" }, config: { ...base.config, variableName: "ignored", shared: true } };
  asset.layers = [owner, image];
  assert.equal(makeSliceExportBatch(asset).items[0].name, "portrait");
  owner.config.variableName = "";
  assert.equal(makeSliceExportBatch(asset).items[0].name, "tx");
  asset.atlasName = "menu";
  assert.equal(makeSliceExportBatch(asset).items[0].name, "tx");
});
test("page PSD protocol constrains requests and requires an explicit load binding", () => {
  const base = { type: "pagePsd", requestId: "request", pageId: "page" };
  assert.ok(isWebviewToHostMessage({ ...base, action: "choose" }));
  assert.ok(isWebviewToHostMessage({ ...base, action: "load", expected: { source: "a.psd", documentId: "art" } }));
  assert.equal(isWebviewToHostMessage({ ...base, action: "load" }), false);
  assert.ok(isWebviewToHostMessage({ ...base, action: "slice", expected: { source: "../art/a.psd", documentId: "art" } }));
  assert.equal(isWebviewToHostMessage({ ...base, action: "slice" }), false);
  assert.equal(isWebviewToHostMessage({ ...base, action: "generate", name: "../a.psd", base64: "YWJj" }), false);
  assert.ok(isWebviewToHostMessage({ ...base, action: "generate", name: "a.psd", base64: "YWJj" }));
  for (const name of ["CON.psd", "a..psd", "../a.psd"]) assert.equal(isWebviewToHostMessage({ ...base, action: "generate", name, base64: "YWJj" }), false);
});
function hostFixture(uri = new Uri("/workspace/layouts/main.gameflow.json")) {
  referenceHost.reset(); const f = fixture(); let text = serializeGameFlowDocument(f.document), opens = 0;
  const doc = { uri, psds: new Map(), currentPsd: { marker: "active editor" }, disposed: false, getText: () => text } as unknown as WorkbenchDocument;
  const documents = new Map();
  const psd = { documents, async openCustomDocument(uri: Uri) { ++opens; const loaded = { uri, panels: new Set(), bytes: Buffer.from("PSD"), model: { asset: f.asset, dirty: false }, dispose() { documents.delete(uri.toString()); } }; documents.set(uri.toString(), loaded); return loaded; } } as unknown as PsdEditorProvider;
  const controller = new PagePsdController(psd, async () => { assert.fail("A background page operation opened the slice editor"); });
  return { ...f, doc, psd, controller, get opens() { return opens; }, setDocument: (document: typeof f.document) => { text = serializeGameFlowDocument(document); } };
}
test("host page PSD choice and generation cancellation leave the working copy unchanged", async () => {
  const f = hostFixture(), before = f.doc.getText();
  for (const action of ["choose", "generate"] as const) assert.equal((await f.controller.handle(f.doc, { type: "pagePsd", requestId: action, pageId: "page", action, name: "a.psd", base64: "YWJj" })).cancelled, true);
  assert.equal(f.opens, 0); assert.equal(f.doc.getText(), before); assert.equal(referenceHost.files.size, 0);
});

const pixel = { width: 1, height: 1, data: new Uint8ClampedArray([1, 2, 3, 255]) };
function smartObjectFixture(bytes: Uint8Array, name: string, linkedId: string, layerId = 1, sibling?: Layer, group = "界面/组") {
  const object: Layer = { id: layerId, name, imageData: pixel,
    placedLayer: { id: linkedId, type: "raster", width: 1, height: 1, transform: [0, 0, 1, 0, 1, 1, 0, 1] } };
  return writePsdUint8Array({ width: 1, height: 1, imageData: pixel,
    children: [{ name: group, children: sibling ? [sibling, object] : [object] }],
    linkedFiles: [{ id: linkedId, name: "content.psd", type: "8BPS", data: bytes }] });
}

test("manual PSD binding chooses actual nested smart objects and loads stable contents", async () => {
  const f = hostFixture();
  const linked = (suffix: number) => "12345678-1234-1234-1234-123456789ab" + suffix;
  const plain = writePsdUint8Array({ width: 1, height: 1, imageData: pixel, children: [{ name: "绘制", imageData: pixel }] });
  const nested = smartObjectFixture(plain, "列表#项", linked(1));
  const outer = smartObjectFixture(nested, "窗口", linked(2), 1, { name: "窗口", imageData: pixel });
  const path = "界面%2F组/窗口/界面%2F组/列表%23项";
  assert.deepEqual(readEmbeddedPsd(outer, path).bytes, plain);
  referenceHost.picked = new Uri("/workspace/art/main.psd");
  referenceHost.files.set(referenceHost.picked.path, outer);
  const request = { type: "pagePsd" as const, action: "choose" as const, requestId: "choose", pageId: f.page.id };
  const inspect = async () => {
    const preview = await f.controller.handle(f.doc, request);
    assert.ok(preview.selectionId);
    assert.equal(preview.base64, Buffer.from(outer).toString("base64"));
    assert.equal(preview.draft, undefined);
    return { ...request, action: "chooseLayer" as const, selectionId: preview.selectionId, requestId: "confirm" };
  };
  const cancel = await inspect();
  assert.equal((await f.controller.handle(f.doc, cancel)).cancelled, true);
  assert.match((await f.controller.handle(f.doc, { ...cancel, layerPath: path })).error!, /已失效/);
  const invalid = await inspect();
  assert.equal(isWebviewToHostMessage({ ...invalid, layerPath: "" }), false);
  assert.match((await f.controller.handle(f.doc, { ...invalid, layerPath: "界面%2F组/窗口~2" })).error!, /找不到可读取/);
  const changed = await inspect();
  referenceHost.files.set(referenceHost.picked.path, nested);
  assert.match((await f.controller.handle(f.doc, { ...changed, layerPath: path })).error!, /文件已变化/);
  referenceHost.files.set(referenceHost.picked.path, outer);
  const changedWhole = { ...await inspect(), wholeFile: true as const };
  assert.equal(isWebviewToHostMessage(changedWhole), true);
  assert.equal(isWebviewToHostMessage({ ...changedWhole, layerPath: path }), false);
  referenceHost.files.set(referenceHost.picked.path, nested);
  assert.match((await f.controller.handle(f.doc, changedWhole)).error!, /文件已变化/);
  referenceHost.files.set(referenceHost.picked.path, outer);
  const confirm = await inspect();
  assert.equal(isWebviewToHostMessage({ ...confirm, layerPath: path }), true);
  assert.match((await f.controller.handle(f.doc, { ...confirm, layerPath: path }, undefined, {})).error!, /已失效/);
  const chosen = await f.controller.handle(f.doc, { ...confirm, layerPath: path });
  assert.equal(chosen.error, undefined);
  assert.equal(chosen.source, "../art/main.psd#" + path);
  assert.equal(chosen.linkedId, linked(1));
  assert.equal(f.opens, 0);
  f.asset.sourceHash = bytesHash(outer);
  const whole = await f.controller.handle(f.doc, { ...await inspect(), wholeFile: true });
  assert.equal(whole.error, undefined);
  assert.equal(whole.source, "../art/main.psd");
  assert.equal(whole.selectionId, undefined);
  assert.equal(whole.draft?.documentId, f.asset.documentId);
  const expected = { source: chosen.source!, documentId: chosen.draft!.documentId };
  f.page.artPsd = expected;
  f.setDocument(f.document);
  const loaded = await f.controller.handle(f.doc, { ...request, action: "load", expected });
  assert.deepEqual(loaded.draft, chosen.draft);
  assert.equal(loaded.base64, Buffer.from(plain).toString("base64"));
  assert.deepEqual(await f.controller.renderSource(f.doc, loaded.draft!.sourceHash), plain);
  const rebased = rebasePagePsds(f.document, f.doc.uri, new Uri("/workspace/copy/deep/main.gameflow.json") as unknown as vscode.Uri);
  assert.equal(rebased.pages[0].artPsd?.source, "../../art/main.psd#" + path);
});

test("generation binds an unbound prototype to the saved PSD and can overwrite with the same embedded source", async () => {
  const f = hostFixture();
  const { bytes: componentBytes, binding } = pagePsdFixture();
  const hash = bytesHash(componentBytes);
  const component = { ...f.page, id: "component", name: "列表项", nodes: [] };
  f.document.pages.push(component);
  f.setDocument(f.document);
  const target = { canvas: "", documentId: f.document.documentId, pageId: component.id };
  const outer = smartObjectFixture(componentBytes, "列表项", "12345678-1234-1234-1234-123456789abc");
  const record = parsePsdBinary(outer).layers.find(layer => layer.nativeId === 1)!;
  const bytes = patchPsdMetadata(outer, new Map([[record.key, { componentSource: {
    ...target, psdId: binding.documentId, sourceHash: hash, embeddedHash: hash
  } }]]));
  const request = { type: "pagePsd" as const, action: "generate" as const, requestId: "generate", pageId: f.page.id,
    name: "main.psd", base64: Buffer.from(bytes).toString("base64") };
  referenceHost.picked = new Uri("/workspace/layouts/main.psd");
  const result = await f.controller.handle(f.doc, { ...request, componentOutputs: [{ ...target, embedded: true }] });
  assert.equal(result.error, undefined);
  const expected = { source: "main.psd#界面%2F组/列表项", documentId: binding.documentId };
  assert.deepEqual(result.componentBindings, [{ ...target, binding: expected }]);
  assert.equal(referenceHost.files.size, 1);
  f.document.pages[1].artPsd = expected;
  f.setDocument(f.document);
  const review = await f.controller.handle(f.doc, { ...request, action: "review", pageId: component.id, expected, component: target });
  assert.equal(review.base64, componentBytes.toString("base64"));
  const again = await f.controller.handle(f.doc, { ...request, componentChecks: [{ ...target, binding: expected, hash }] });
  assert.equal(again.error, undefined);
  assert.equal(referenceHost.files.size, 1);
  const grouped = smartObjectFixture(componentBytes, "列表项", "12345678-1234-1234-1234-123456789abc", 1, undefined, "引用原型");
  const groupedRecord = parsePsdBinary(grouped).layers.find(layer => layer.nativeId === 1)!;
  const moved = patchPsdMetadata(grouped, new Map([[groupedRecord.key, {
    ...(parsePsdBinary(bytes).layers.find(layer => layer.nativeId === 1)!.metadata as object), referencedTemplate: true
  }]]));
  const regenerated = await f.controller.handle(f.doc, { ...request, base64: Buffer.from(moved).toString("base64"),
    componentChecks: [{ ...target, binding: expected, hash }] });
  assert.equal(regenerated.error, undefined);
  const migrated = { ...expected, source: "main.psd#引用原型/列表项" };
  assert.deepEqual(regenerated.componentBindings, [{ ...target, binding: migrated }]);
  f.document.pages[1].artPsd = migrated;
  f.setDocument(f.document);
  const reread = await f.controller.handle(f.doc, { ...request, action: "review", pageId: component.id, expected: migrated, component: target });
  assert.equal(reread.base64, componentBytes.toString("base64"));
});
test("component PSD companion generation protects existing files and waits for the parent save", async () => {
  const f = hostFixture();
  const { binding: art, bytes } = pagePsdFixture();
  const component: GameFlowPage = { ...f.page, id: "component", name: "列表项", nodes: [] };
  f.document.pages.push(component);
  f.setDocument(f.document);
  const request = { type: "pagePsd" as const, requestId: "generate", pageId: f.page.id,
    action: "generate" as const, name: "login.psd", base64: bytes.toString("base64"),
    componentOutputs: [{ canvas: "", pageId: component.id, documentId: f.document.documentId,
      name: "list.psd", base64: bytes.toString("base64") }] };
  assert.equal(isWebviewToHostMessage(request), true);
  assert.equal(isWebviewToHostMessage({ ...request, componentOutputs: [{ ...request.componentOutputs[0], name: "../list.psd" }] }), false);
  assert.equal((await f.controller.handle(f.doc, request)).cancelled, true);
  assert.equal(referenceHost.files.size, 0);
  referenceHost.picked = new Uri("/workspace/art/login.psd");
  referenceHost.files.set("/workspace/layouts/list.psd", Buffer.from("existing companion name"));
  const generated = await f.controller.handle(f.doc, request);
  assert.equal(generated.error, undefined);
  assert.deepEqual(generated.componentBindings?.map(item => item.binding), [{ source: "list-2.psd", documentId: art.documentId }]);
  assert.equal(referenceHost.files.get("/workspace/layouts/list.psd")?.toString(), "existing companion name");
  assert.deepEqual(referenceHost.files.get("/workspace/layouts/list-2.psd"), bytes);
  assert.deepEqual(referenceHost.files.get("/workspace/art/login.psd"), bytes);

  component.artPsd = generated.componentBindings![0].binding;
  f.setDocument(f.document);
  const target = { canvas: "", pageId: component.id, documentId: f.document.documentId };
  const reviewed = await f.controller.handle(f.doc, { type: "pagePsd", requestId: "source", action: "review",
    pageId: component.id, component: target, expected: component.artPsd });
  assert.equal(reviewed.base64, bytes.toString("base64"));
  assert.equal(reviewed.draft?.documentId, art.documentId);
  const stale = await f.controller.handle(f.doc, { ...request, componentOutputs: [], componentChecks: [
    { ...target, binding: component.artPsd, hash: "0".repeat(64) },
  ] });
  assert.match(stale.error!, /组件 PSD 已变化/);
  assert.deepEqual(referenceHost.files.get("/workspace/art/login.psd"), bytes);
});
test("generating a bound page and its missing component together checks the original component binding", async () => {
  const { binding, bytes } = pagePsdFixture();
  for (const outcome of ["generate", "cancel", "restored", "rebound", "changed during save"] as const) {
    const f = hostFixture();
    f.page.artPsd = binding;
    const missingBinding = { documentId: "old-art", source: "服务器列表项.psd" };
    const component = { ...f.page, id: "component", nodes: [], artPsd: missingBinding };
    f.document.pages.push(component);
    f.setDocument(f.document);
    const target = { canvas: "", pageId: component.id, documentId: f.document.documentId };
    const review = { type: "pagePsd" as const, action: "review" as const, requestId: "read",
      pageId: component.id, expected: missingBinding, component: target };
    const missing = await f.controller.handle(f.doc, review);
    assert.equal(missing.missingComponent, true, missing.error);
    const parent = new Uri("/workspace/layouts/login.psd");
    const source = "/workspace/layouts/服务器列表项.psd";
    if (outcome !== "cancel") referenceHost.picked = parent;
    if (outcome === "restored") referenceHost.files.set(source, "restored art");
    if (outcome === "rebound") { component.artPsd = { ...binding }; f.setDocument(f.document); }
    if (outcome === "changed during save") referenceHost.beforeRename = uri => {
      if (uri.path === source) referenceHost.files.set(source, "restored art");
    };
    const request = { type: "pagePsd" as const, action: "generate" as const, requestId: "generate",
      pageId: f.page.id, expected: binding, name: binding.source, base64: bytes.toString("base64"),
      componentOutputs: [{ ...target, missingBinding, name: missingBinding.source, base64: bytes.toString("base64") }] };
    assert.ok(isWebviewToHostMessage(request));
    assert.equal(isWebviewToHostMessage({ ...request, componentOutputs: [{ ...request.componentOutputs[0],
      missingBinding: { ...missingBinding, source: "C:/invalid.psd" } }] }), false);
    const result = await f.controller.handle(f.doc, request);
    if (outcome === "generate") {
      assert.equal(result.error, undefined);
      assert.deepEqual(result.componentBindings, [{ ...target, binding: { source: missingBinding.source, documentId: binding.documentId } }]);
      assert.deepEqual(referenceHost.files.get(source), bytes);
      assert.deepEqual(referenceHost.files.get(parent.path), bytes);
      assert.equal(referenceHost.files.size, 2);
    } else if (outcome === "cancel") {
      assert.ok(result.cancelled);
      assert.equal(referenceHost.files.size, 0);
    } else {
      assert.match(result.error!, /组件 PSD.*已变化/);
      assert.equal(referenceHost.files.has(parent.path), false);
      if (outcome !== "rebound") assert.deepEqual([...referenceHost.files], [[source, "restored art"]]);
    }
  }
});

test("host page PSD loading uses the saved relative source and preserves the active editor", async () => {
  const f = hostFixture(); f.page.artPsd = { source: "../art/login.psd", documentId: "art" }; f.setDocument(f.document);
  const active = f.doc.currentPsd;
  const response = await f.controller.handle(f.doc, { type: "pagePsd", requestId: "load", pageId: "page", action: "load", expected: f.page.artPsd });
  assert.equal(response.error, undefined); assert.equal(response.source, "../art/login.psd"); assert.equal(response.draft?.documentId, "art");
  assert.equal(f.doc.currentPsd, active); assert.equal(f.opens, 1); assert.equal(f.doc.psds.size, 0); assert.equal(f.psd.documents.size, 0);
  const stale = await f.controller.handle(f.doc, { type: "pagePsd", requestId: "old", pageId: "page", action: "load", expected: { source: "other.psd", documentId: "art" } });
  assert.match(stale.error!, /已变化/); assert.equal(f.opens, 1);
});
test("page art validates the bound identity while explicit slicing opens the current file at that path", async () => {
  const f = hostFixture(); f.page.artPsd = { source: "a.psd", documentId: "wrong" }; f.setDocument(f.document);
  assert.match((await f.controller.handle(f.doc, { type: "pagePsd", requestId: "bad", pageId: "page", action: "load", expected: f.page.artPsd })).error!, /身份/);
  const controller = new PagePsdController(f.psd, async (doc, uri) => { doc.currentPsd = doc.psds.get(uri.toString()); });
  const sliced = await controller.handle(f.doc, { type: "pagePsd", requestId: "slice", pageId: "page", action: "slice", expected: f.page.artPsd });
  assert.equal(sliced.error, undefined);
  assert.equal(f.doc.currentPsd?.uri.path, "/workspace/layouts/a.psd");
  assert.equal(f.doc.currentPsd?.model.asset.documentId, "art");
  assert.match((await f.controller.handle(f.doc, { type: "pagePsd", requestId: "gone", pageId: "deleted", action: "choose" })).error!, /已删除/);
});
test("save as rebases every page PSD while preserving source file identity", () => {
  const f = fixture(); f.page.artPsd = { source: "../art/login.psd", documentId: "art" };
  const rebased = rebasePagePsds(f.document, new Uri("/workspace/layouts/main.gameflow.json") as unknown as vscode.Uri, new Uri("/workspace/copy/deep/main.gameflow.json") as unknown as vscode.Uri);
  assert.equal(rebased.pages[0].artPsd?.source, "../../art/login.psd"); assert.equal(rebased.pages[0].artPsd?.documentId, "art");
  assert.notEqual(pagePsdKey(rebased.pages[0].artPsd), pagePsdKey(f.page.artPsd)); assert.equal(f.page.artPsd.source, "../art/login.psd");
});

test("host choice previews plain PSDs before binding and generation returns the saved file", async () => {
  for (const action of ["choose", "generate"] as const) {
    const f = hostFixture(); referenceHost.picked = new Uri("/workspace/art/chosen.psd");
    const fixture = pagePsdFixture().bytes;
    if (action === "choose") {
      referenceHost.files.set(referenceHost.picked.path, fixture);
      f.asset.sourceHash = bytesHash(fixture);
    }
    const request = { type: "pagePsd" as const, requestId: action, pageId: "page", action, name: "chosen.psd", base64: "YWJj" };
    let result = await f.controller.handle(f.doc, request);
    if (action === "choose") {
      assert.ok(result.selectionId, "a plain PSD must wait for the binding target to be confirmed");
      assert.equal(result.base64, Buffer.from(fixture).toString("base64"));
      assert.equal(result.draft, undefined);
      assert.equal(f.opens, 0);
      const confirm = { ...request, action: "chooseLayer" as const, selectionId: result.selectionId, wholeFile: true as const };
      referenceHost.files.set(referenceHost.picked.path, "changed PSD");
      assert.match((await f.controller.handle(f.doc, confirm)).error!, /文件已变化/);
      referenceHost.files.set(referenceHost.picked.path, fixture);
      const preview = await f.controller.handle(f.doc, request);
      assert.ok(preview.selectionId);
      result = await f.controller.handle(f.doc, { ...confirm, selectionId: preview.selectionId });
    }
    assert.equal(result.error, undefined); assert.equal(result.source, "../art/chosen.psd"); assert.equal(result.draft?.documentId, "art");
    assert.equal(f.opens, 1); assert.equal(parseGameFlowDocument(f.doc.getText()).pages[0].artPsd, undefined);
    assert.deepEqual(referenceHost.files.get("/workspace/art/chosen.psd"), action === "generate" ? Buffer.from("abc") : fixture);
  }
});

test("PSD sync copy recovers from other occupied save paths and keeps cancellation read-only", async () => {
  const { binding, bytes } = pagePsdFixture();
  for (const retry of [true, false]) {
    const f = hostFixture();
    const original = new Uri("/workspace/layouts/" + binding.source);
    const occupied = new Uri("/workspace/layouts/occupied.psd");
    const copy = new Uri("/workspace/layouts/sync-copy.psd");
    f.page.artPsd = binding;
    f.asset.documentId = binding.documentId;
    f.setDocument(f.document);
    const before = f.doc.getText();
    referenceHost.files.set(original.path, "original");
    referenceHost.files.set(occupied.path, "existing");
    referenceHost.readOverride = async uri => {
      if (uri.path === original.path) return bytes;
      throw new FileSystemError("FileNotFound", uri.path);
    };
    const request = { type: "pagePsd" as const, requestId: "review", pageId: f.page.id, expected: binding };
    const reviewed = await f.controller.handle(f.doc, { ...request, action: "review" });
    assert.ok(reviewed.draft, reviewed.error);
    referenceHost.saveSelections = retry ? [occupied, occupied, copy] : [occupied];
    referenceHost.warningResponse = retry ? "另选文件" : undefined;
    const result = await f.controller.handle(f.doc, { ...request, action: "syncCopy", name: "sync-copy.psd",
      sourceHash: reviewed.draft.sourceHash, reviewStamp: bytesHash(Buffer.from(JSON.stringify(reviewed.draft))),
      base64: bytes.toString("base64") });
    assert.equal(result.error, undefined);
    assert.equal(result.cancelled, retry ? undefined : true);
    assert.equal(result.source, retry ? "sync-copy.psd" : undefined);
    assert.equal(referenceHost.warnings.length, retry ? 2 : 1);
    assert.match(referenceHost.warnings[0], /已存在/);
    assert.equal(referenceHost.files.get(original.path), "original");
    assert.equal(referenceHost.files.get(occupied.path), "existing");
    assert.equal(referenceHost.files.has(copy.path), retry);
    assert.equal([...referenceHost.files.keys()].some(path => path.endsWith(".sync-tmp")), false);
    assert.equal(f.doc.getText(), before);
  }
});

test("PSD sync can overwrite the bound source and keeps PSD and sidecar consistent on failure", async () => {
  const { binding, bytes, asset } = pagePsdFixture();
  const configName = sidecarName(binding.source);
  const config = Buffer.from(JSON.stringify(makeSidecar(asset)));
  const layer = parsePsdBinary(bytes).layers.find(item => item.metadata)!;
  const output = Buffer.from(patchPsdMetadata(bytes, new Map([[layer.key, { ...(layer.metadata as object), syncProbe: true }]])));
  assert.notEqual(bytesHash(bytes), bytesHash(output));

  for (const outcome of ["overwrite", "cancel", "dirty", "stale", "configFailure"] as const) {
    const f = hostFixture(new Uri("/d:/Project/Canvas/main.gameflow.json"));
    const original = new Uri("/d:/Project/Canvas/" + binding.source);
    const sidecar = new Uri("/d:/Project/Canvas/" + configName);
    f.page.artPsd = binding;
    f.setDocument(f.document);
    referenceHost.files.set(original.path, bytes);
    referenceHost.files.set(sidecar.path, config);
    const request = { type: "pagePsd" as const, requestId: "overwrite", pageId: f.page.id, expected: binding };
    const reviewed = await f.controller.handle(f.doc, { ...request, action: "review" });
    assert.ok(reviewed.draft, reviewed.error);
    referenceHost.picked = outcome === "cancel" ? undefined : new Uri("/D:/project/canvas/" + binding.source);
    if (outcome === "dirty") {
      const text = new TestTextDocument(sidecar, config.toString());
      text.isDirty = true;
      workspace.textDocuments.push(text);
    }
    if (outcome === "stale") referenceHost.files.set(original.path, output);
    if (outcome === "configFailure") referenceHost.beforeRename = target => {
      if (target.path === sidecar.path) throw new FileSystemError("NoPermissions", "配置写入失败");
    };
    const result = await f.controller.handle(f.doc, { ...request, action: "syncCopy", name: "sync-copy.psd",
      sourceHash: reviewed.draft.sourceHash, reviewStamp: bytesHash(Buffer.from(JSON.stringify(reviewed.draft))),
      base64: output.toString("base64") });
    if (outcome === "overwrite") {
      assert.equal(result.error, undefined);
      assert.equal(result.source, binding.source);
      assert.equal(result.draft?.sourceHash, bytesHash(output));
      assert.equal(JSON.parse(String(referenceHost.files.get(sidecar.path))).source.sha256, bytesHash(output));
      assert.deepEqual(referenceHost.files.get(original.path), output);
    } else {
      if (outcome === "cancel") assert.equal(result.cancelled, true);
      else assert.match(result.error!, /未保存修改|已变化|配置写入失败/);
      assert.deepEqual(referenceHost.files.get(original.path), outcome === "stale" ? output : bytes);
      assert.deepEqual(referenceHost.files.get(sidecar.path), config);
    }
    assert.equal(referenceHost.files.size, 2);
    assert.equal(f.opens, 0);
  }
});

test("background PSD reads release ownership so same-name regeneration can repeat", async () => {
  const f = hostFixture(); referenceHost.picked = new Uri("/workspace/art/chosen.psd");
  const request = { type: "pagePsd" as const, requestId: "repeat", pageId: "page", action: "generate" as const, name: "chosen.psd", base64: "YWJj" };
  for (let i = 0; i < 3; i++) {
    const result = await f.controller.handle(f.doc, request);
    assert.equal(result.error, undefined); assert.equal(result.draft?.documentId, "art");
    assert.equal(f.doc.psds.size, 0); assert.equal(f.psd.documents.size, 0);
  }
  assert.equal(f.opens, 3);
});

test("PSD regeneration protects dirty configuration and other editing sessions before writing", async () => {
  for (const mode of ["dirty", "foreign", "text"] as const) {
    const f = hostFixture(), uri = new Uri("/workspace/art/chosen.psd"); referenceHost.picked = uri;
    referenceHost.files.set(uri.path, "original");
    const loaded = await f.psd.openCustomDocument(uri as unknown as vscode.Uri, {} as never, {} as never);
    if (mode === "dirty") { Object.defineProperty(loaded.model, "dirty", { value: true }); f.doc.psds.set(uri.toString(), loaded); }
    if (mode === "text") { loaded.dispose(); const text = new TestTextDocument(uri, "unsaved"); text.isDirty = true; workspace.textDocuments.push(text); }
    const result = await f.controller.handle(f.doc, { type: "pagePsd", requestId: mode, pageId: "page", action: "generate", name: "chosen.psd", base64: "YWJj" });
    assert.ok(result.error); assert.equal(referenceHost.files.get(uri.path), "original");
    if (mode === "dirty") assert.equal(f.doc.psds.get(uri.toString()), loaded);
  }
});

test("page loading retains active slice sessions and unsaved drafts", async () => {
  for (const mode of ["current", "panel", "dirty"] as const) {
    const f = hostFixture(), uri = new Uri("/workspace/art/login.psd");
    f.page.artPsd = { source: "../art/login.psd", documentId: "art" }; f.setDocument(f.document);
    referenceHost.files.set(uri.path, "PSD"); f.asset.sourceHash = bytesHash(Buffer.from("PSD"));
    const loaded = await f.psd.openCustomDocument(uri as unknown as vscode.Uri, {} as never, {} as never);
    f.doc.psds.set(uri.toString(), loaded);
    if (mode === "current") f.doc.currentPsd = loaded;
    if (mode === "panel") loaded.panels.add({} as never);
    if (mode === "dirty") Object.defineProperty(loaded.model, "dirty", { value: true });
    const result = await f.controller.handle(f.doc, { type: "pagePsd", requestId: mode, pageId: "page", action: "load", expected: f.page.artPsd });
    assert.equal(result.error, undefined); assert.equal(f.doc.psds.get(uri.toString()), loaded); assert.equal(f.psd.documents.get(uri.toString()), loaded);
  }
});

test("Windows page PSD choice and generation ignore drive and common directory casing", async () => {
  for (const action of ["choose", "generate"] as const) {
    const f = hostFixture(new Uri("/d:/Users/Bite/Project/layouts/main.gameflow.json"));
    referenceHost.picked = new Uri("/D:/users/bite/project/Art/登录.PSD");
    const fixture = pagePsdFixture().bytes;
    if (action === "choose") {
      referenceHost.files.set(referenceHost.picked.path, fixture);
      f.asset.sourceHash = bytesHash(fixture);
    }
    const request = { type: "pagePsd" as const, requestId: action, pageId: "page", action, name: "登录.PSD", base64: "YWJj" };
    let result = await f.controller.handle(f.doc, request);
    if (action === "choose") {
      assert.ok(result.selectionId);
      result = await f.controller.handle(f.doc, { ...request, action: "chooseLayer", selectionId: result.selectionId, wholeFile: true });
    }
    assert.equal(result.error, undefined); assert.equal(result.source, "../Art/登录.PSD");
    assert.equal(f.opens, 1); assert.equal(parseGameFlowDocument(f.doc.getText()).pages[0].artPsd, undefined);
    assert.deepEqual(referenceHost.files.get(referenceHost.picked.path), action === "generate" ? Buffer.from("abc") : fixture);
  }
});
test("Windows page PSD rejects a genuinely different drive before loading or generating", async () => {
  for (const action of ["choose", "generate"] as const) {
    const f = hostFixture(new Uri("/d:/project/layouts/main.gameflow.json"));
    referenceHost.picked = new Uri("/E:/project/art/login.psd");
    const before = f.doc.getText();
    const result = await f.controller.handle(f.doc, { type: "pagePsd", requestId: action, pageId: "page", action, name: "login.psd", base64: "YWJj" });
    assert.match(result.error!, /同一磁盘/); assert.equal(f.opens, 0); assert.equal(referenceHost.files.size, 0);
    assert.equal(f.doc.getText(), before);
  }
});
test("Windows save as rebases page PSD with mixed drive casing and preserves target spelling", () => {
  const f = fixture(); f.page.artPsd = { source: "../Art/登录.PSD", documentId: "art" };
  const rebased = rebasePagePsds(f.document, new Uri("/d:/Project/layouts/main.gameflow.json") as unknown as vscode.Uri, new Uri("/D:/project/copy/deep/main.gameflow.json") as unknown as vscode.Uri);
  assert.equal(rebased.pages[0].artPsd?.source, "../../Art/登录.PSD");
  assert.equal(f.page.artPsd.source, "../Art/登录.PSD");
});
test("remote POSIX page PSD paths preserve case-sensitive directory identity", async () => {
  const owner = new Uri("/workspace/Layouts/main.gameflow.json"), target = new Uri("/workspace/layouts/Art/login.PSD");
  owner.scheme = target.scheme = "vscode-remote"; owner.authority = target.authority = "ssh-remote+test";
  const f = hostFixture(owner); referenceHost.picked = target;
  const bytes = pagePsdFixture().bytes;
  referenceHost.files.set(target.path, bytes);
  f.asset.sourceHash = bytesHash(bytes);
  const request = { type: "pagePsd" as const, requestId: "remote", pageId: "page" };
  const preview = await f.controller.handle(f.doc, { ...request, action: "choose" });
  assert.ok(preview.selectionId);
  const result = await f.controller.handle(f.doc, { ...request, action: "chooseLayer", selectionId: preview.selectionId, wholeFile: true });
  assert.equal(result.error, undefined); assert.equal(result.source, "../layouts/Art/login.PSD");
});

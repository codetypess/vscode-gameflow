import assert from "node:assert/strict";
import type * as vscode from "vscode";
import { readFileSync } from "node:fs";
import { CanvasReferenceController } from "../src/canvas-reference-controller";
import { PrototypeEditorNavigation } from "../src/prototype-editor-navigation";
import type { WorkbenchDocument } from "../src/workbench-document";
import type { PrototypeReveal } from "../shared/prototype-navigation";
import { canvasFingerprint, composeCanvasPage, editCanvasPage } from "../shared/canvas-instances";
import { makeCanvasInstance } from "../shared/canvas-references";
import { insertNode } from "../shared/editor-ops";
import { parseGameFlowDocument } from "../shared/model";
import type { HostToWebviewMessage } from "../shared/protocol";
import { referenceHost, TestTextDocument, Uri, workspace } from "./vscode-reference-host";

export const canvasReferenceHostTests: { name: string; run: () => Promise<void> }[] = [];
const test = (name: string, run: () => Promise<void>) => canvasReferenceHostTests.push({ name, run });

test("prototype navigation waits for the target editor, follows nested visits and restores the original selection and camera", async () => {
  const f = fixture();
  try {
    const key = "shared-components.gameflow.json";
    const model = parseGameFlowDocument(f.source);
    model.pages.push({ id: "item0002", name: "下一页", kind: "screen", rootType: "UIBox", frame: model.pages[0].frame, nodes: [] });
    const external = new TestTextDocument(Uri.joinPath(f.document.uri, "..", key), JSON.stringify(model));
    referenceHost.files.set(external.uri.path, external.getText());
    await f.controller.refresh();
    const sources = f.controller.loadedSources;
    const localDoc = f.document as unknown as WorkbenchDocument, otherDoc = external as unknown as WorkbenchDocument;
    const navigation = new PrototypeEditorNavigation(new Map([localDoc, otherDoc].map(d => [d.uri.toString(), d])), "gameflow.canvasEditor");
    const messages: PrototypeReveal[] = [];
    const panel = () => ({ active: false, reveal() {}, webview: { postMessage: async (msg: PrototypeReveal) => { messages.push(msg); return true; } } } as unknown as vscode.WebviewPanel);
    navigation.ready(localDoc.uri, panel());
    const local = parseGameFlowDocument(localDoc.getText()), other = sources[key].document!;
    const origin = { documentId: local.documentId, pageId: local.pages[0].id, nodeId: local.pages[0].nodes[0].id, camera: { x: 24, y: 73, zoom: 0.81 } };
    const target = { documentId: other.documentId, pageId: other.pages[0].id };
    const request = { type: "openPrototype" as const, source: key, origin, target, continuing: false };
    await assert.rejects(navigation.navigate(localDoc, sources, { ...request, source: "../unknown.gameflow.json" }), /不可用/);
    await assert.rejects(navigation.navigate(localDoc, sources, { ...request, target: { ...target, documentId: "replaced" } }), /身份/);
    assert.equal(referenceHost.commands.length, 0);
    const opening = navigation.navigate(localDoc, sources, request);
    assert.equal(referenceHost.commands.at(-1)?.uri.toString(), otherDoc.uri.toString());
    assert.equal(messages.length, 0);
    navigation.ready(otherDoc.uri, panel());
    await opening;
    assert.deepEqual(messages.at(-1), { type: "revealPrototype", location: target, canReturn: true });
    const second = { ...target, pageId: other.pages[1].id };
    await navigation.navigate(otherDoc, {}, { ...request, origin: target, source: "", target: second, continuing: true });
    await navigation.navigate(otherDoc, {}, { type: "returnToPrototype", pageId: second.pageId });
    assert.deepEqual(messages.at(-1), { type: "revealPrototype", location: target, canReturn: true });
    await navigation.navigate(otherDoc, {}, { type: "returnToPrototype", pageId: target.pageId });
    assert.deepEqual(messages.at(-1), { type: "revealPrototype", location: origin, canReturn: false });
    assert.equal(referenceHost.commands.length, 1);
  } finally { f.controller.dispose(); }
});
function fixture(ownerPath = "/workspace/modules/demo.gameflow.json") {
  referenceHost.reset();
  const document = new TestTextDocument(new Uri(ownerPath), readFileSync("sample/canvas-reference-demo.gameflow.json", "utf8"));
  const source = readFileSync("sample/shared-components.gameflow.json", "utf8");
  referenceHost.files.set("/workspace/modules/shared-components.gameflow.json", source);
  workspace.textDocuments.push(document);
  const messages: Extract<HostToWebviewMessage, { type: "canvasSources" }>[] = [];
  let notification: (() => void) | undefined;
  const webview = { postMessage(message: HostToWebviewMessage) {
    if (message.type === "canvasSources") { messages.push(message); notification?.(); }
    return Promise.resolve(true);
  } } as unknown as vscode.Webview;
  return { document, source, messages, controller: new CanvasReferenceController(document as unknown as vscode.TextDocument, webview),
    nextMessage: () => new Promise<void>((resolve, reject) => { const timeout = setTimeout(() => reject(new Error("source refresh timed out")), 2000); notification = () => { clearTimeout(timeout); notification = undefined; resolve(); }; }) };
}

test("host references follow unsaved source edits and disk deletion/recreation with clean documents open", async () => {
  const f = fixture();
  try {
    await f.controller.refresh();
    assert.ok(f.messages.at(-1)!.sources["shared-components.gameflow.json"].document);
    const opened = await workspace.openTextDocument(new Uri("/workspace/modules/shared-components.gameflow.json"));
    opened.text = f.source.replace("来自公共模块的组件", "源文件尚未保存"); opened.isDirty = true;
    let next = f.nextMessage(); referenceHost.fireText(opened); await next;
    assert.equal(f.messages.at(-1)!.sources["shared-components.gameflow.json"].document!.pages[0].nodes.find(node=>node.id==="cardtext")!.text, "源文件尚未保存");
    opened.isDirty = false;
    referenceHost.files.delete(opened.uri.path);
    next = f.nextMessage(); referenceHost.watchers[0].delete.fire(); await next;
    assert.match(f.messages.at(-1)!.sources["shared-components.gameflow.json"].error!, /文件不存在/);
    referenceHost.files.set(opened.uri.path, f.source.replace("来自公共模块的组件", "磁盘文件已恢复"));
    next = f.nextMessage(); referenceHost.watchers[0].create.fire(); await next;
    assert.equal(f.messages.at(-1)!.sources["shared-components.gameflow.json"].document!.pages[0].nodes.find(node=>node.id==="cardtext")!.text, "磁盘文件已恢复");
    assert.equal(f.document.text.includes("demoref1"), true, "source updates do not replace the edited file");
  } finally { f.controller.dispose(); }
});

test("host source epochs suppress stale reads and disposal releases all watchers and subscriptions", async () => {
  const f = fixture();
  let resolveOld!: (bytes: Uint8Array) => void;
  referenceHost.readOverride = () => new Promise(resolve => { resolveOld = resolve; });
  const stale = f.controller.refresh();
  referenceHost.readOverride = undefined;
  referenceHost.files.set("/workspace/modules/shared-components.gameflow.json", f.source.replace("来自公共模块的组件", "最新文件内容"));
  await f.controller.refresh();
  resolveOld(Buffer.from(f.source)); await stale;
  assert.equal(f.messages.length, 1);
  assert.equal(f.messages[0].sources["shared-components.gameflow.json"].document!.pages[0].nodes.find(node=>node.id==="cardtext")!.text, "最新文件内容");
  f.controller.dispose();
  assert.ok(referenceHost.watchers.every(watcher => watcher.disposed));
  referenceHost.fireText(f.document);
  await f.controller.refresh();
  assert.equal(f.messages.length, 1);
});

test("host file selection returns relative module paths, migrates legacy identities and opens only known sources", async () => {
  const f = fixture();
  try {
    const legacy = parseGameFlowDocument(f.source); delete legacy.elementIdScheme;
    referenceHost.files.set("/workspace/common/ui.gameflow.json", JSON.stringify(legacy));
    referenceHost.picked = new Uri("/workspace/common/ui.gameflow.json");
    await f.controller.choose();
    const result = f.messages.at(-1)!;
    assert.equal(result.pickedSource, "../common/ui.gameflow.json");
    const source = result.sources[result.pickedSource!].document!;
    assert.equal(source.elementIdScheme, "nanoid-8");
    assert.notEqual(source.pages[0].id, legacy.pages[0].id);
    assert.ok(source.pages[0].nodes.some(node => node.id === source.pages[0].componentRootId));
    assert.equal(workspace.textDocuments.find(document => document.uri.path === referenceHost.picked!.path)!.isDirty, true);
    await f.controller.open("../unknown.gameflow.json"); assert.equal(referenceHost.commands.length, 0);
    await f.controller.open(result.pickedSource!);
    assert.equal(referenceHost.commands[0].command, "vscode.openWith");
    assert.equal(referenceHost.commands[0].uri.path, "/workspace/common/ui.gameflow.json");
  } finally { f.controller.dispose(); }
});

test("host rejects a new cross-file cycle against the candidate document", async () => {
  const f = fixture();
  try {
    const current = parseGameFlowDocument(f.document.text);
    const first = current.pages[0];
    first.nodes = [];
    const second = { ...first, id: "second01", nodes: [] };
    current.pages.push(second);
    f.document.text = JSON.stringify(current);
    const sourceKey = "shared-components.gameflow.json";
    const external = parseGameFlowDocument(f.source);
    const definition = external.pages[0];
    definition.nodes.push({ ...makeCanvasInstance(current, first, "demo.gameflow.json", "backref1"), parentId: definition.componentRootId });
    referenceHost.files.set("/workspace/modules/" + sourceKey, JSON.stringify(external));
    referenceHost.files.set("/workspace/modules/copy.gameflow.json", JSON.stringify(current));
    referenceHost.picked = new Uri("/workspace/modules/copy.gameflow.json");
    await f.controller.choose();
    referenceHost.picked = new Uri("/workspace/modules/" + sourceKey);
    await f.controller.choose();
    const sources = f.messages.at(-1)!.sources;
    const insert = (targetPageId: string) => editCanvasPage(current, targetPageId, sources, page =>
      insertNode(page, makeCanvasInstance(external, definition, sourceKey, "outgoing")));
    assert.throws(() => insert(first.id), /循环画布引用/);
    assert.equal(first.nodes.length, 0);
    assert.equal(insert(second.id).pages.at(-1)?.nodes[0].prefab?.source, sourceKey);
    const copy = editCanvasPage(current, first.id, sources, page => insertNode(page, makeCanvasInstance(current, first, "copy.gameflow.json", "copyref1")));
    assert.equal(copy.pages[0].nodes[0].prefab?.source, "copy.gameflow.json");
  } finally { f.controller.dispose(); }
});

test("host invalid dependency JSON reports an error and recovers when the file is corrected", async () => {
  const f = fixture();
  try {
    referenceHost.files.set("/workspace/modules/shared-components.gameflow.json", "{");
    await f.controller.refresh();
    assert.match(f.messages.at(-1)!.sources["shared-components.gameflow.json"].error!, /Invalid JSON/);
    referenceHost.files.set("/workspace/modules/shared-components.gameflow.json", f.source);
    const next = f.nextMessage(); referenceHost.watchers[0].change.fire(); await next;
    assert.ok(f.messages.at(-1)!.sources["shared-components.gameflow.json"].document);
  } finally { f.controller.dispose(); }
});

test("Explorer drops resolve mixed-case Windows paths and associate each result with the drop", async () => {
  const f = fixture("/D:/Workspace/Modules/demo.gameflow.json");
  const name = "公共 组件.gameflow.json";
  try {
    referenceHost.files.set("/d:/workspace/modules/" + name, f.source);
    referenceHost.files.set("/D:/Workspace/Modules/" + name, f.source);
    await f.controller.choose({ requestId: "external", uri: "file:///d%3A/workspace/modules/" + encodeURIComponent(name) });
    const result = f.messages.at(-1)!;
    assert.equal(result.sourceRequestId, "external");
    assert.equal(result.pickedSource, name);
    assert.ok(result.sources[name].document);
    await f.controller.choose({ requestId: "local", uri: "file:///d%3A/workspace/modules/demo.gameflow.json" });
    assert.equal(f.messages.at(-1)?.sourceRequestId, "local");
    assert.equal(f.messages.at(-1)?.pickedSource, "");
    await f.controller.choose({ requestId: "wrong-drive", uri: "file:///e%3A/workspace/modules/other.gameflow.json" });
    assert.equal(f.messages.at(-1)?.sourceRequestId, "wrong-drive");
    assert.match(f.messages.at(-1)?.error ?? "", /同一磁盘/);
  } finally { f.controller.dispose(); }
});

test("host apply preserves dirty source text and submits source and cleanup in one edit",async()=>{
  const f=fixture();try {
    await f.controller.refresh();const sources=f.messages.at(-1)!.sources, current=parseGameFlowDocument(f.document.text);
    const c=composeCanvasPage(current,current.pages[0],sources), id=[...c.info].find(([,m])=>m.ownerId==="demoref1"&&m.target.path.at(-1)?.nodeId==="cardtext")![0];
    const edited=editCanvasPage(current,current.pages[0].id,sources,page=>({...page,nodes:page.nodes.map(n=>n.id===id?{...n,text:"应用文案"}:n)}));
    f.document.text=JSON.stringify(edited);++f.document.version;
    const source=await workspace.openTextDocument(new Uri("/workspace/modules/shared-components.gameflow.json"));
    const dirty=parseGameFlowDocument(source.text);dirty.title="源未保存的其他修改";source.text=JSON.stringify(dirty);source.isDirty=true;++source.version;
    await f.controller.refresh();const expected=Object.fromEntries(Object.entries(f.messages.at(-1)!.sources).map(([key,entry])=>[key,canvasFingerprint(entry.document!)]));
    await f.controller.apply({pageId:current.pages[0].id,ownerId:"demoref1",selections:edited.pages[0].nodes.find(n=>n.id==="demoref1")!.instanceEdits!.overrides.map(patch=>({target:patch.target,fields:["text"]}))},expected,f.document.version);
    assert.equal(referenceHost.edits.length,1);assert.equal(referenceHost.edits[0].edits.length,2);
    const result=parseGameFlowDocument(source.text);assert.equal(result.title,dirty.title);assert.equal(result.pages[0].nodes.find(node=>node.id==="cardtext")!.text,"应用文案");assert.equal(source.isDirty,true);
    assert.equal(parseGameFlowDocument(f.document.text).pages[0].nodes.find(n=>n.id==="demoref1")!.instanceEdits!.overrides.length,0);
  } finally {f.controller.dispose();}
});
test("host rejects stale sources, stale instance versions and refused edits without losing either document",async()=>{
  const f=fixture();try {
    await f.controller.refresh();const current=parseGameFlowDocument(f.document.text),sources=f.messages.at(-1)!.sources;
    const c=composeCanvasPage(current,current.pages[0],sources),id=[...c.info].find(([,m])=>m.ownerId==="demoref1"&&m.target.path.at(-1)?.nodeId==="cardtext")![0];
    f.document.text=JSON.stringify(editCanvasPage(current,current.pages[0].id,sources,page=>({...page,nodes:page.nodes.map(n=>n.id===id?{...n,text:"局部"}:n)})));
    const before=f.document.text, sourceBefore=f.source, request={pageId:current.pages[0].id,ownerId:"demoref1"};
    await assert.rejects(f.controller.apply(request,{},f.document.version),/源组件已变化/);
    await assert.rejects(f.controller.apply(request,{},99),/实例文档已变化/);
    referenceHost.readOnly.add("/workspace/modules/shared-components.gameflow.json");
    await assert.rejects(f.controller.apply(request,{"shared-components.gameflow.json":canvasFingerprint(sources["shared-components.gameflow.json"].document!)},f.document.version),/只读/);
    referenceHost.readOnly.clear();
    referenceHost.rejectApply=true;
    await assert.rejects(f.controller.apply(request,{"shared-components.gameflow.json":canvasFingerprint(sources["shared-components.gameflow.json"].document!)},f.document.version),/未能应用/);
    assert.equal(f.document.text,before);assert.equal(workspace.textDocuments.find(d=>d!==f.document)!.text,sourceBefore);
    assert.equal(referenceHost.edits.length,1);
  } finally {f.controller.dispose();}
});

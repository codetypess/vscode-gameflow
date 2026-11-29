import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import type * as vscode from "vscode";
import { builtinImage, imageSlotRequest, isImageSlot, nodeImageSlot } from "../shared/image-slots";
import { CUSTOM_IMAGE_DIRECTORY_KEY, customImagePath, isCustomImage, listCustomImages, MAX_CUSTOM_IMAGE_BYTES, type CustomImage } from "../shared/custom-images";
import { createDefaultGameFlowDocument, parseGameFlowDocument, serializeGameFlowDocument } from "../shared/model";
import { makeNode } from "../shared/editor-ops";
import { isPrefabExportBatch, planPrefabExport, resourceUrl } from "../shared/prefab-export";
import { prototypeExportPage } from "../shared/prototype-export-page";
import { isWebviewToHostMessage } from "../shared/protocol";
import { WorkbenchSettingsController } from "../src/workbench-settings-controller";
import { referenceHost, Uri } from "./vscode-reference-host";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { NodeView } from "../webview/editor/node-view";
import { SliceResourcesProvider, type Resources } from "../webview/runtime/resource-context";
import { importSignature } from "../webview/psd/import-signature";
import { missingComponentLayers } from "../shared/psd-component-layers";

const png = builtinImage("image/default")!;
const bytes = Buffer.from(png.dataUri.split(",")[1], "base64");
const custom: CustomImage = { id: createHash("sha256").update(bytes).digest("hex"), name: "图标/默认图片.PNG", width: png.width, height: png.height, dataUri: png.dataUri };
const uri = (path: string) => new Uri(path) as unknown as vscode.Uri;
function context() {
  const values = new Map<string, unknown>();
  const state = { keys: () => [...values.keys()], get: (key: string) => values.get(key), update: async (key: string, value: unknown) => { values.set(key, value); } };
  return { values, context: { workspaceState: state, globalState: { ...state, setKeysForSync() {} } } as Pick<vscode.ExtensionContext, "workspaceState" | "globalState"> };
}

export const customImageTests = [
  { name: "custom image slots validate PNG dimensions and survive document and prototype export round trips", run() {
    assert.equal(isCustomImage(custom), true);
    const slot = { custom, art: { path: "shared/art.png" } };
    assert.equal(isImageSlot(slot), true);
    for (const invalid of [{ ...custom, width: 42 }, { ...custom, height: 0 }, { ...custom, id: "not-a-hash" }, { ...custom, name: "../private.png" }, { ...custom, dataUri: "https://example.com/a.png" }, { ...custom, dataUri: "data:image/png;base64,AAAA" }, { ...custom, extra: 1 }]) assert.equal(isImageSlot({ custom: invalid }), false);
    assert.equal(isImageSlot({ custom, builtin: "button/gray" }), false);
    const document = createDefaultGameFlowDocument("custom-roundtrip");
    document.pages[0].nodes = [{ ...makeNode("image", "custom1", 0, 0), image: slot }];
    const reread = parseGameFlowDocument(serializeGameFlowDocument(document));
    assert.deepEqual(reread.pages[0].nodes[0].image, slot);
    assert.deepEqual(prototypeExportPage(reread.pages[0]).nodes[0].image, { custom });
  } },
  { name: "custom button states use prototype snapshots, art priority and disk resources in prefab mode", run() {
    const button = { ...makeNode("button", "button1", 0, 0), normalSkin: { builtin: "button/gray" }, selectedSkin: { custom }, widget: { selected: true } };
    assert.deepEqual(nodeImageSlot(button, "prototype"), { custom });
    assert.equal(imageSlotRequest(button.selectedSkin, "prototype").kind, "custom");
    assert.deepEqual(imageSlotRequest(button.selectedSkin, "prefab"), { kind: "resource", ref: { path: customImagePath(custom) } });
    assert.deepEqual(imageSlotRequest({ custom, art: { path: "shared/art.png" } }, "art"), { kind: "resource", ref: { path: "shared/art.png" } });
    assert.deepEqual(nodeImageSlot({ ...button, selectedSkin: { art: { path: "shared/art.png" } } }, "prototype"), button.normalSkin);
  } },
  { name: "custom snapshots export once per content into valid Prefab image plans", async run() {
    const document = createDefaultGameFlowDocument("custom-prefab");
    document.exportDirectory = "ui";
    const page = document.pages[0]; page.exportName = "Custom";
    page.nodes = [{ ...makeNode("image", "image1", 0, 0), image: { custom } }, { ...makeNode("button", "button1", 0, 80), normalSkin: { custom }, selectedSkin: { custom: { ...custom, name: "same.png" } } }];
    const plan = await planPrefabExport(document, page, async () => { throw new Error("custom images must not require external files"); });
    assert.deepEqual(plan.missing, []);
    assert.equal(plan.batch.images.length, 1);
    assert.equal(isPrefabExportBatch(plan.batch), true);
    assert.deepEqual(Buffer.from(plan.batch.images[0].base64, "base64"), bytes);
    assert.equal(plan.batch.images[0].path, customImagePath(custom));
    assert.equal((plan.batch.prefab._$child as Record<string, unknown>[])[0].skin, resourceUrl(customImagePath(custom)));
  } },
  { name: "custom images replace imported PSD pixels and remain image leaves in component sources", run() {
    const document = createDefaultGameFlowDocument("custom-import");
    const page = document.pages[0], box = makeNode("container", "box1", 0, 0);
    const image = { ...makeNode("image", "image1", 0, 0), parentId: box.id, imageData: png.dataUri, image: { custom, art: { path: "shared/art.png" } } };
    page.nodes = [box, image];
    const resources: Resources = { mode: "prototype", entries: new Map(), sizes: new Map(), resolve: () => ({ status: "loading" }), refresh() {} };
    const markup = renderToStaticMarkup(createElement(SliceResourcesProvider, { value: resources, children: createElement(NodeView, { page, node: image }) }));
    assert(!markup.includes('<img src="data:'), "the imported bitmap must not hide the selected custom snapshot");
    assert(markup.includes("正在装载图片"));
    assert.notEqual(importSignature(page), importSignature({ ...page, nodes: [box, { ...image, image: { art: image.image.art } }] }));
    assert.deepEqual(missingComponentLayers(page, box.id, [{ key: 0, name: image.name, kind: "image", children: [] }]), []);
  } },
  { name: "custom directory works without projects, persists locally, cancels safely and clears independently", async run() {
    referenceHost.reset(); const state = context();
    referenceHost.directories.add("/library");
    const controller = new WorkbenchSettingsController(state.context);
    await controller.set("customImages", uri("/library"));
    assert.equal((await controller.snapshot()).customImageDirectory, "/library");
    assert.equal(state.values.get(CUSTOM_IMAGE_DIRECTORY_KEY), "file:///library");
    const reopened = new WorkbenchSettingsController(state.context);
    assert.equal((await reopened.snapshot()).customImageDirectory, "/library");
    assert.equal(await reopened.choose("customImages"), false);
    assert.equal((await reopened.snapshot()).customImageDirectory, "/library");
    await assert.rejects(reopened.set("customImages", uri("/file.png")), /有效文件或目录/);
    assert.equal((await reopened.snapshot()).customImageDirectory, "/library");
    await reopened.set("customImages");
    assert.equal((await controller.snapshot()).customImageDirectory, undefined);
    await assert.rejects(controller.listImages(), /选择自定义图片目录/);
    assert.equal(referenceHost.files.size, 0);
    controller.dispose(); reopened.dispose();
  } },
  { name: "custom directory lists nested rasters and rejects traversal, symlinks and oversized reads", async run() {
    referenceHost.reset(); const state = context();
    for (const folder of ["/library", "/library/图标", "/library/linked"]) referenceHost.directories.add(folder);
    referenceHost.symlinks.add("/library/linked"); referenceHost.symlinks.add("/library/link.png");
    for (const file of ["z.PNG", "图标/a.jpg", "图标/b.webp", "图标/c.gif", "readme.txt", "linked/secret.png", "link.png"]) referenceHost.files.set("/library/" + file, bytes);
    const controller = new WorkbenchSettingsController(state.context);
    await controller.set("customImages", uri("/library"));
    const images = await controller.listImages();
    assert.deepEqual(new Set(images), new Set(["z.PNG", "图标/a.jpg", "图标/b.webp", "图标/c.gif"]));
    assert.equal((await controller.readImage("z.PNG")).dataUri, png.dataUri);
    for (const path of ["../private.png", "/private.png", "C:/a.png", "a\\b.png", "图标/../../private.png", "readme.txt"]) {
      const before = referenceHost.reads.length;
      await assert.rejects(controller.readImage(path), /相对路径无效/);
      assert.equal(referenceHost.reads.length, before);
      assert.equal(isWebviewToHostMessage({ type: "workbenchSettings", requestId: "r", action: "readCustomImage", path }), false);
    }
    for (const path of ["linked/secret.png", "link.png"]) await assert.rejects(controller.readImage(path), /符号链接/);
    referenceHost.files.set("/library/large.png", new Uint8Array(MAX_CUSTOM_IMAGE_BYTES + 1));
    await assert.rejects(controller.readImage("large.png"), /5 MB/);
    assert.equal(isWebviewToHostMessage({ type: "workbenchSettings", requestId: "r", action: "readCustomImage", path: "图标/a.jpg" }), true);
    assert.equal(isWebviewToHostMessage({ type: "workbenchSettings", requestId: "r", action: "listCustomImages", path: "a.png" }), false);
    controller.dispose();
  } },
  { name: "custom library reports empty folders and bounds deeply nested or oversized libraries", async run() {
    const empty = { list: async () => [], read: async () => bytes };
    assert.deepEqual(await listCustomImages(empty), []);
    await assert.rejects(listCustomImages({ ...empty, list: async () => [{ name: "nested", kind: "directory" }] }), /16 层/);
    await assert.rejects(listCustomImages({ ...empty, list: async () => Array.from({ length: 5001 }, (_, i) => ({ name: i + ".png", kind: "file" })) }), /5000/);
  } }
];

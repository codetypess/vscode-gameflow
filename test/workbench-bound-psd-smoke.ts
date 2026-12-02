import * as vscode from "vscode";
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { writePsdUint8Array } from "ag-psd";
import type { GameFlowEditorProvider } from "../src/gameflow-editor-provider";
import type { PsdEditorProvider } from "../src/psd-editor-provider";
import { PagePsdController } from "../src/page-psd-controller";
import { bytesHash } from "../src/psd-document-model";
import { createDefaultGameFlowDocument, serializeGameFlowDocument } from "../shared/model";
import { makeNode } from "../shared/editor-ops";
import { parsePsdBinary, patchPsdMetadata } from "../shared/psd-binary";
import { createPsdStructure } from "../shared/psd-structure";
import { FOREIGN_PSD_SETTINGS, makeSidecar } from "../shared/psd-meta";
import { bindPrototypePsd } from "../shared/psd-prototype";

/** A retained slice session must load with the same identity context as a cold page preview. */
export async function boundPsdSessionChecks(api: { workbench: GameFlowEditorProvider; psd: PsdEditorProvider }, directory: string) {
  const token = new vscode.CancellationTokenSource();
  const source = "retained-art.psd", file = join(directory, "retained.gameflow.json");
  const uri = vscode.Uri.file(file), psdUri = vscode.Uri.file(join(directory, source));
  const meta = join(directory, "retained-art.meta.json");
  const pixels = (red: number) => ({ width: 2, height: 2, data: new Uint8ClampedArray(Array(4).fill([red, 20, 30, 255]).flat()) });
  const bytes = (red: number) => writePsdUint8Array({ width: 2, height: 2, imageData: pixels(red),
    children: [{ id: 42, name: "Icon", imageData: pixels(red) }] });
  const original = bytes(10), changed = bytes(200);
  const asset = createPsdStructure(parsePsdBinary(original), source, bytesHash(original));
  assert.equal(asset.hasEmbeddedIdentity, false);
  asset.layers[0].config = { enabled: true, name: "Icon", exportName: "retained_icon", nineGrid: null };
  const config = JSON.stringify(makeSidecar(asset));
  const document = createDefaultGameFlowDocument("retained-art-test");
  const page = { ...document.pages[0], nodes: [makeNode("image", "image001", 0, 0)], artPsd: { source, documentId: asset.documentId } };
  page.nodes[0].name = "Icon";
  document.pages = [page];
  document.interactions = [];
  const text = serializeGameFlowDocument(document);
  writeFileSync(file, text); writeFileSync(psdUri.fsPath, original); writeFileSync(meta, config);
  const open = (target = uri) => api.workbench.openCustomDocument(target, { backupId: undefined, untitledDocumentData: undefined }, token.token);
  let doc = await open();
  try {
    await api.workbench.openPsd(doc, psdUri);
    assert.equal(doc.currentPsd!.configReadIssue, undefined);
    assert.equal(doc.dirty, false);
    doc.dispose();
    writeFileSync(psdUri.fsPath, changed);
    doc = await open();
    const restored = doc.currentPsd!;
    assert.ok(restored, "restore the remembered PSD session");
    assert.equal(restored.configReadIssue, undefined, "restored bound PSD accepts an external pixel update");
    assert.equal(restored.model.asset.documentId, asset.documentId);
    assert.equal(restored.model.asset.sourceHash, bytesHash(changed));
    assert.equal(restored.model.asset.layers[0].config.exportName, "retained_icon");
    assert.equal(doc.dirty, false);
    const controller = new PagePsdController(api.psd, async () => assert.fail("preview opened the slice editor"));
    const result = await controller.handle(doc, { type: "pagePsd", requestId: "retained", action: "load", pageId: page.id, expected: page.artPsd });
    assert.equal(result.error, undefined);
    assert.equal(result.base64, Buffer.from(changed).toString("base64"));
    assert.equal(result.draft!.documentId, asset.documentId);
    assert.equal(bindPrototypePsd(page, document.documentId, restored.model.asset, true).nodes[0].image?.art?.source?.layerId,
      asset.layers[0].metadata.layerId);
    writeFileSync(psdUri.fsPath, bytes(100));
    await api.workbench.openPsd(doc, psdUri);
    assert.equal(doc.currentPsd, restored);
    assert.equal(restored.configReadIssue, undefined, "explicit reload also retains the bound identity");
    assert.equal(restored.model.asset.sourceHash, bytesHash(bytes(100)));
    assert.equal(restored.model.asset.layers[0].config.exportName, "retained_icon");
    assert.equal(doc.dirty, false);
    assert.equal(readFileSync(file, "utf8"), text);
    assert.equal(readFileSync(meta, "utf8"), config);
    doc.dispose();

    // Open slicing before any page-preview request, with no remembered session.
    const freshUri = vscode.Uri.file(join(directory, "fresh-bound.gameflow.json"));
    writeFileSync(freshUri.fsPath, text);
    doc = await open(freshUri);
    await api.workbench.openPsd(doc, psdUri);
    assert.equal(doc.currentPsd!.configReadIssue, undefined);
    assert.equal(doc.currentPsd!.model.asset.documentId, asset.documentId);
    doc.dispose();

    // An unrelated file still needs strict identity validation.
    const unboundUri = vscode.Uri.file(join(directory, "unbound.gameflow.json"));
    writeFileSync(unboundUri.fsPath, serializeGameFlowDocument({ ...document, pages: [{ ...page, artPsd: undefined }] }));
    doc = await open(unboundUri);
    await api.workbench.openPsd(doc, psdUri);
    assert.equal(doc.currentPsd!.configReadIssue, FOREIGN_PSD_SETTINGS);
    doc.dispose();

    const foreign = patchPsdMetadata(changed, new Map([[asset.layers[0].key,
      { ...asset.layers[0].metadata, documentId: "a-different-design" }]]));
    writeFileSync(psdUri.fsPath, foreign);
    doc = await open();
    assert.equal(doc.currentPsd!.configReadIssue, FOREIGN_PSD_SETTINGS, "a real embedded identity mismatch is still rejected");
    assert.equal(readFileSync(meta, "utf8"), config);
    assert.deepEqual(readFileSync(psdUri.fsPath), Buffer.from(foreign));
    return ["bound PSD session restore/open/reload preserve identity after external saves without rewriting files; foreign sources stay rejected"];
  } finally { doc.dispose(); token.dispose(); }
}

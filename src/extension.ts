import * as vscode from "vscode";
import type { SelfUpdateClient } from "./extension-updates";
import { createGameFlowDocument } from "./create-document";
import { restoreRetainedEditors } from "./retained-editors";
import { PsdEditorProvider, PSD_EDITOR_VIEW_TYPE } from "./psd-editor-provider";
import {
  GAMEFLOW_EDITOR_VIEW_TYPE,
  GameFlowEditorProvider
} from "./gameflow-editor-provider";
const { activateSelfUpdate } = require("../tools/internal-extensions/self-update.cjs") as {
  activateSelfUpdate(context: vscode.ExtensionContext, namespace: string): SelfUpdateClient;
};

async function switchCanvasEditor(workbench: GameFlowEditorProvider, target: string, resource?: vscode.Uri, ...context: unknown[]) {
  const tab = vscode.window.tabGroups.activeTabGroup.activeTab;
  const input = tab?.input;
  const fromCanvas = input instanceof vscode.TabInputCustom && input.viewType === GAMEFLOW_EDITOR_VIEW_TYPE;
  if (!tab || !(fromCanvas || input instanceof vscode.TabInputText) || fromCanvas !== (target === "default")) return;
  const uri = input.uri;
  if (!/\.gameflow\.json$/i.test(uri.path) || (resource && resource.toString() !== uri.toString())) return;

  const canvas = fromCanvas ? workbench.documents.get(uri.toString()) : undefined;
  const text = fromCanvas ? undefined : vscode.window.activeTextEditor?.document;
  // A clean tab can still have an edit queued in the webview.
  if (canvas) await workbench.flush(canvas);
  const hasEdits = () => canvas?.dirty || text?.isDirty;
  if ((hasEdits() || tab.isDirty) && !await vscode.workspace.save(uri)) return;
  if (vscode.window.tabGroups.activeTabGroup.activeTab !== tab || hasEdits()) return;
  await vscode.commands.executeCommand("reopenActiveEditorWith", target, ...context);
}

export function activate(context: vscode.ExtensionContext) {
  const updates = activateSelfUpdate(context, "gameflow");
  const psd = new PsdEditorProvider(context, updates);
  const workbench = new GameFlowEditorProvider(context, psd);
  context.subscriptions.push(
    vscode.window.registerCustomEditorProvider(PSD_EDITOR_VIEW_TYPE, psd, { supportsMultipleEditorsPerDocument: false, webviewOptions: { retainContextWhenHidden: true } }),
    vscode.commands.registerCommand("gameflow.openPsd", (uri?: vscode.Uri) => workbench.activeDocument ? workbench.openPsd(workbench.activeDocument, uri) : psd.open(uri)),
    vscode.window.registerCustomEditorProvider(
      GAMEFLOW_EDITOR_VIEW_TYPE,
      workbench,
      {
        supportsMultipleEditorsPerDocument: false,
        webviewOptions: { retainContextWhenHidden: true }
      }
    ),
    vscode.commands.registerCommand("gameflow.createCanvas", () =>
      createGameFlowDocument("planning")
    ),
    vscode.commands.registerCommand("gameflow.createPrototypeCanvas", (uri?: vscode.Uri) =>
      createGameFlowDocument("prototype", uri)
    ),
    vscode.commands.registerCommand("gameflow.editAsJson", (uri?: vscode.Uri, ...context: unknown[]) =>
      switchCanvasEditor(workbench, "default", uri, ...context)),
    vscode.commands.registerCommand("gameflow.editAsPrototype", (uri?: vscode.Uri, ...context: unknown[]) =>
      switchCanvasEditor(workbench, GAMEFLOW_EDITOR_VIEW_TYPE, uri, ...context))
  );
  context.subscriptions.push(restoreRetainedEditors({
    [GAMEFLOW_EDITOR_VIEW_TYPE]: workbench.documents,
    [PSD_EDITOR_VIEW_TYPE]: psd.documents
  }));
  return { psd, workbench, updates };
}

export function deactivate(): void {
  // VS Code disposes subscriptions registered on the extension context.
}

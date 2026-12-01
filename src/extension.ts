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

async function switchCanvasEditor(workbench: GameFlowEditorProvider, target: string, resource?: vscode.Uri) {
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
  if (vscode.window.tabGroups.activeTabGroup.activeTab !== tab) return;
  if (hasEdits() || tab.isDirty) {
    if (text) {
      if (!await text.save()) return;
    } else {
      await vscode.commands.executeCommand("workbench.action.files.save");
    }
  }
  if (vscode.window.tabGroups.activeTabGroup.activeTab !== tab || hasEdits()) return;
  const targetGroup = vscode.window.tabGroups.all.find(group => group.tabs.some(({ input }) => {
    if (fromCanvas && input instanceof vscode.TabInputText) return input.uri.toString() === uri.toString();
    return !fromCanvas && input instanceof vscode.TabInputCustom
      && input.viewType === GAMEFLOW_EDITOR_VIEW_TYPE && input.uri.toString() === uri.toString();
  }));
  await vscode.commands.executeCommand("vscode.openWith", uri, target, {
    viewColumn: (targetGroup ?? tab.group).viewColumn, preview: false
  });
}

export function activate(context: vscode.ExtensionContext) {
  const updates = activateSelfUpdate(context, "gameflow");
  const psd = new PsdEditorProvider(context, updates);
  const workbench = new GameFlowEditorProvider(context, psd);
  const referenceDrop = new vscode.TreeItem("拖入画布文件以引用");
  referenceDrop.iconPath = new vscode.ThemeIcon("references");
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
    vscode.commands.registerCommand("gameflow.createProject", (uri?: vscode.Uri) => psd.settings.createProject(uri)),
    vscode.commands.registerCommand("gameflow.openProject", (uri?: vscode.Uri) => psd.settings.openProject(uri)),
    vscode.commands.registerCommand("gameflow.createCanvas", () =>
      createGameFlowDocument("planning")
    ),
    vscode.commands.registerCommand("gameflow.createPrototypeCanvas", (uri?: vscode.Uri) =>
      createGameFlowDocument("prototype", uri)
    ),
    vscode.commands.registerCommand("gameflow.referenceCanvasFile", (uri?: vscode.Uri, selection?: vscode.Uri[]) =>
      workbench.referenceCanvasFile(uri, selection)
    ),
    vscode.window.createTreeView("gameflow.referenceDrop", {
      treeDataProvider: { getChildren: () => [referenceDrop], getTreeItem: item => item },
      dragAndDropController: {
        dragMimeTypes: [],
        dropMimeTypes: ["text/uri-list"],
        async handleDrop(_target, transfer, token) {
          const data = await transfer.get("text/uri-list")?.asString();
          if (token.isCancellationRequested) return;
          const uris = data?.split(/\r?\n/).map(line => line.trim()).filter(line => line && !line.startsWith("#"));
          let uri: vscode.Uri | undefined;
          if (uris?.length === 1) {
            try { uri = vscode.Uri.parse(uris[0], true); }
            catch { /* The file reference action reports unsupported input. */ }
          }
          await workbench.referenceCanvasFile(uri);
        },
      },
    }),
    vscode.commands.registerCommand("gameflow.editAsJson", (uri?: vscode.Uri) =>
      switchCanvasEditor(workbench, "default", uri)),
    vscode.commands.registerCommand("gameflow.editAsPrototype", (uri?: vscode.Uri) =>
      switchCanvasEditor(workbench, GAMEFLOW_EDITOR_VIEW_TYPE, uri))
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

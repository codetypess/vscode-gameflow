import * as vscode from "vscode";
import { findCanvasTarget, type CanvasSources } from "../shared/canvas-references";
import { parseGameFlowDocument } from "../shared/model";
import { PrototypeNavigation, type PrototypeReveal } from "../shared/prototype-navigation";
import type { WebviewToHostMessage } from "../shared/protocol";
import type { WorkbenchDocument } from "./workbench-document";

type Request = Extract<WebviewToHostMessage, { type: "openPrototype" | "returnToPrototype" }>;

export class PrototypeEditorNavigation {
  private panels = new Map<string, vscode.WebviewPanel>();
  private waiting = new Map<string, (panel: vscode.WebviewPanel) => void>();
  private history = new PrototypeNavigation((file, message) => this.reveal(file, message));
  private busy = false;
  constructor(private documents: ReadonlyMap<string, WorkbenchDocument>, private viewType: string) {}

  ready(uri: vscode.Uri, panel: vscode.WebviewPanel) {
    const file = uri.toString();
    this.panels.set(file, panel);
    this.waiting.get(file)?.(panel);
  }
  close(uri: vscode.Uri, panel: vscode.WebviewPanel) {
    const file = uri.toString();
    if (this.panels.get(file) !== panel) return;
    this.panels.delete(file);
    this.history.forget(file);
  }

  async navigate(doc: WorkbenchDocument, sources: CanvasSources, request: Request) {
    if (this.busy) return;
    this.busy = true;
    try {
      const file = doc.uri.toString();
      if (request.type === "returnToPrototype") return await this.history.back(file, request.pageId);
      const current = parseGameFlowDocument(doc.getText());
      const source = findCanvasTarget(current, {}, { ...request.origin, source: "" });
      const target = findCanvasTarget(current, sources, { ...request.target, source: request.source });
      if (!source.page || !target.page) throw new Error(source.error ?? target.error);
      const targetFile = target.key ? vscode.Uri.joinPath(doc.uri, "..", target.key).toString() : file;
      await this.history.open({ file, location: request.origin }, { file: targetFile, location: request.target }, request.continuing);
    } finally { this.busy = false; }
  }

  private async reveal(file: string, message: PrototypeReveal) {
    const uri = vscode.Uri.parse(file);
    let panel = this.panels.get(file);
    if (panel) {
      if (!panel.active) panel.reveal(panel.viewColumn);
    } else {
      // openWith can finish before the new webview has handled its initial document.
      let timer: ReturnType<typeof setTimeout> | undefined;
      const ready = new Promise<vscode.WebviewPanel>((resolve, reject) => {
        this.waiting.set(file, resolve);
        timer = setTimeout(() => reject(new Error("目标原型编辑器尚未就绪，请重试。")), 20000);
      });
      try {
        [panel] = await Promise.all([ready, vscode.commands.executeCommand("vscode.openWith", uri, this.viewType, { preview: false })]);
      } finally {
        clearTimeout(timer);
        this.waiting.delete(file);
      }
    }
    const document = this.documents.get(file);
    if (!document) throw new Error("目标原型文件已关闭。");
    const target = findCanvasTarget(parseGameFlowDocument(document.getText()), {}, { ...message.location, source: "" });
    if (!target.page) throw new Error(target.error);
    if (!await panel.webview.postMessage(message)) throw new Error("目标原型编辑器已关闭，请重试。");
  }
}

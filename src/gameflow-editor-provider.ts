import * as vscode from "vscode";
import { attachExtensionUpdates } from "./extension-updates";
import { constants } from "node:fs";
import { copyFile, rename } from "node:fs/promises";
import { GAMEFLOW_SCHEMA_VERSION, parseGameFlowDocument, serializeGameFlowDocument, validateGameFlowDocument } from "../shared/model";
import { posix } from "node:path";
import { isPrototypeCamera, isWebviewToHostMessage, type HostToWebviewMessage } from "../shared/protocol";
import { pagePreviewCache, previewCacheGeneration } from "./page-preview-cache";
import { isPsdEditorRequest, type PsdEditorMessage } from "../shared/psd-editor-protocol";
import { configureGameFlowWebview } from "./webview-html";
import { CanvasReferenceController, type CanvasDocumentAccess, type CanvasText } from "./canvas-reference-controller";
import { PsdEditorProvider, type PsdDocument } from "./psd-editor-provider";
import { bytesHash } from "./psd-document-model";
import { WorkbenchDocument, type WorkbenchChange } from "./workbench-document";
import { opposite, replayCanvasChange, type HistoryAction, type HistoryEntry, type HistoryScope } from "../shared/canvas-history";
import { PrototypeEditorNavigation } from "./prototype-editor-navigation";
import { readWorkbenchSlices } from "./slice-resource-controller";
import { saveWorkbenchOutput } from "./psd-file-io";
import { persistPsdImport, readPsdForImport } from "./psd-import";

import { boundPagePsdId, PagePsdController, PagePsdWatcher, rebasePagePsds } from "./page-psd-controller";
import { exportPrefab, inspectPrefabFile } from "./prefab-export-controller";
import { prefabExportNameIssue } from "../shared/prefab-export-name";
import { prefabExportDirectoryError } from "../shared/export-directory";
import { canvasVersionControls, readCanvasVersion } from "./canvas-version-control";
import { canvasVersionPages } from "../shared/page-version-changes";

export const GAMEFLOW_EDITOR_VIEW_TYPE = "gameflow.canvasEditor";
const explain = (error: unknown) => error instanceof Error ? error.message : String(error);
interface Checkpoint {
  schema: "gameflow.workbench-draft"; version: 1; source: string;
  text: string; baseline: string; diskHash: string; psds: string[]; currentPsd?: string;
  backups?: { source: string; id: string }[];
}
async function read(uri: vscode.Uri) { return new TextDecoder().decode(await vscode.workspace.fs.readFile(uri)); }
async function optional(uri: vscode.Uri) { try { return await read(uri); } catch (error) { if (error instanceof vscode.FileSystemError && error.code === "FileNotFound") return undefined; throw error; } }
async function remove(uri: vscode.Uri) { try { await vscode.workspace.fs.delete(uri); } catch (error) { if (!(error instanceof vscode.FileSystemError && error.code === "FileNotFound")) throw error; } }
async function write(uri: vscode.Uri, text: string) {
  const temp = uri.with({ path: `${uri.path}.${crypto.randomUUID()}.tmp` });
  try { await vscode.workspace.fs.writeFile(temp, new TextEncoder().encode(text)); await vscode.workspace.fs.rename(temp, uri, { overwrite: true }); }
  finally { await remove(temp); }
}
async function reviewCanvasSave(doc: WorkbenchDocument, draft: string, diskText: string | undefined, token: vscode.CancellationToken, approvedText?: string) {
  for (;;) {
    if (token.isCancellationRequested || doc.disposed) throw new vscode.CancellationError();
    if (doc.getText() !== draft) throw new Error("保存期间出现了新修改，请再次保存。");
    if (vscode.workspace.textDocuments.some(text => text.uri.toString() === doc.uri.toString() && text.isDirty)) throw new Error("原型在文本编辑器中有未保存修改，请先处理后重试。");
    if (diskText === undefined || diskText === draft || diskText === approvedText || bytesHash(new TextEncoder().encode(diskText)) === doc.diskHash) return diskText;

    const overwrite = "覆盖保存";
    const choice = await vscode.window.showWarningMessage(
      `「${doc.uri.path.split("/").pop()}」已被外部修改。要用当前画布覆盖磁盘上的文件吗？`,
      { modal: true }, overwrite);
    if (choice !== overwrite || token.isCancellationRequested) throw new vscode.CancellationError();
    approvedText = diskText;
    diskText = await optional(doc.uri);
  }
}
async function writeCanvas(uri: vscode.Uri, text: string, create: boolean) {
  // workspace.fs.rename emits a workbench file-move operation. Replacing the
  // active custom resource that way disposes/recreates it from a stale backup.
  const bytes = new TextEncoder().encode(text);
  if (uri.scheme !== "file" && !create) { await vscode.workspace.fs.writeFile(uri, bytes); return; }
  const temp = uri.with({ path: `${uri.path}.${crypto.randomUUID()}.tmp` });
  try {
    await vscode.workspace.fs.writeFile(temp, bytes);
    if (uri.scheme !== "file") await vscode.workspace.fs.copy(temp, uri, { overwrite: false });
    else if (create) await copyFile(temp.fsPath, uri.fsPath, constants.COPYFILE_EXCL);
    else await rename(temp.fsPath, uri.fsPath);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (create && (code === "EEXIST" || code === "FileExists")) throw new Error("保存时原路径出现了同名文件，画布上的修改已保留。");
    throw error;
  } finally { await remove(temp); }
}

/** One native working copy owns the prototype and its PSD configuration sessions. */
export class GameFlowEditorProvider implements vscode.CustomEditorProvider<WorkbenchDocument> {
  readonly documents = new Map<string, WorkbenchDocument>();
  private readonly navigation = new PrototypeEditorNavigation(this.documents, GAMEFLOW_EDITOR_VIEW_TYPE);
  private readonly pagePsds: PagePsdController;
  private readonly changes = new vscode.EventEmitter<vscode.CustomDocumentEditEvent<WorkbenchDocument>>();
  private readonly uriChanges = new vscode.EventEmitter<vscode.Uri>();
  readonly onDidChangeCustomDocument = this.changes.event;
  constructor(private readonly context: vscode.ExtensionContext, readonly psd: PsdEditorProvider) {
    this.pagePsds = new PagePsdController(psd, (doc, uri, checkBinding) => this.openPsd(doc, uri, checkBinding));
    context.subscriptions.push(this.changes, this.uriChanges, psd.onDidChangeCustomDocument(event => {
      const owner = [...this.documents.values()].find(doc => doc.psds.get(event.document.uri.toString()) === event.document);
      if (!owner) return;
      this.nativeEdit({ document: owner, label: event.label,
        undo: async () => { await event.undo(); for (const panel of owner.panels) void panel.webview.postMessage({ type: "pagePsdChanged", documentId: event.document.model.asset.documentId } satisfies HostToWebviewMessage); await owner.refresh(); this.checkpoint(owner); },
        redo: async () => { await event.redo(); for (const panel of owner.panels) void panel.webview.postMessage({ type: "pagePsdChanged", documentId: event.document.model.asset.documentId } satisfies HostToWebviewMessage); await owner.refresh(); this.checkpoint(owner); }
      });
      for (const panel of owner.panels) void panel.webview.postMessage({ type: "pagePsdChanged", documentId: event.document.model.asset.documentId } satisfies HostToWebviewMessage);
      void owner.refresh(); this.checkpoint(owner);
    }));
  }
  get activeDocument() { return [...this.documents.values()].find(doc => [...doc.panels].some(panel => panel.active)); }
  async referenceCanvasFile(uri?: vscode.Uri, selection?: readonly vscode.Uri[]) {
    const panel = [...(this.activeDocument?.panels ?? [])].find(item => item.active);
    if (!panel) {
      void vscode.window.showInformationMessage("请先进入目标画板。");
      return;
    }
    if (!uri || !/\.gameflow\.json$/i.test(uri.path) || (selection?.length ?? 0) > 1) {
      void vscode.window.showInformationMessage("请选择一个 .gameflow.json 文件。");
      return;
    }
    await panel.webview.postMessage({ type: "referenceCanvasFile", uri: uri.toString() } satisfies HostToWebviewMessage);
  }
  private stateKey(uri: vscode.Uri) { return `gameflow.workbench.psd.${uri.toString()}`; }
  private envelope(doc: WorkbenchDocument): Checkpoint {
    return { schema: "gameflow.workbench-draft", version: 1, source: doc.uri.toString(), text: doc.getText(), baseline: doc.baseline, diskHash: doc.diskHash, psds: [...doc.psds.keys()], currentPsd: doc.currentPsd?.uri.toString() };
  }
  private checkpoint(doc: WorkbenchDocument) {
    void doc.enqueue(async () => {
      if (!doc.dirty) { await remove(doc.cache); return; }
      await vscode.workspace.fs.createDirectory(vscode.Uri.joinPath(doc.cache, ".."));
      await write(doc.cache, JSON.stringify(this.envelope(doc)));
    }).catch(error => { if (!doc.disposed) void vscode.window.showErrorMessage(`工作台草稿备份失败：${explain(error)}`); });
  }
  async openCustomDocument(uri: vscode.Uri, context: vscode.CustomDocumentOpenContext, cancellation: vscode.CancellationToken): Promise<WorkbenchDocument> {
    const cache = vscode.Uri.joinPath(this.context.globalStorageUri, "workbench-drafts", `${bytesHash(new TextEncoder().encode(uri.toString()))}.json`);
    const raw = await optional(context.backupId ? vscode.Uri.parse(context.backupId) : cache);
    let recovery: Checkpoint | undefined;
    if (raw) {
      const value = JSON.parse(raw) as Checkpoint;
      if (value.schema !== "gameflow.workbench-draft" || value.version !== 1 || value.source !== uri.toString() || typeof value.text !== "string" || typeof value.baseline !== "string" || !/^[a-f0-9]{64}$/.test(value.diskHash) || !Array.isArray(value.psds) || value.psds.length > 32 || value.psds.some(source => typeof source !== "string" || !/\.psd$/i.test(vscode.Uri.parse(source).path))) throw new Error("工作台恢复草稿格式无效，原草稿已保留。");
      parseGameFlowDocument(value.text); recovery = value;
    }
    const doc = new WorkbenchDocument(uri, recovery?.text ?? await read(uri), cache);
    doc.announced = !recovery;
    if (recovery) { doc.baseline = recovery.baseline; doc.diskHash = recovery.diskHash; }
    this.documents.set(uri.toString(), doc);
    doc.onDispose = () => { if (this.documents.get(uri.toString()) === doc) this.documents.delete(uri.toString()); };
    try {
      const last = recovery?.currentPsd ?? this.context.workspaceState.get<string>(this.stateKey(uri));
      for (const source of new Set([...(recovery?.psds ?? []), ...(last ? [last] : [])])) {
        const existing = this.psd.documents.get(source);
        if (existing && !existing.disposed) { if (recovery) throw new Error("恢复的 PSD 已在另一会话打开，草稿已保留。"); void vscode.window.showWarningMessage("上次的 PSD 已在其他工作台中打开，请在那里编辑或先关闭该工作台。"); continue; }
        try {
          const target = vscode.Uri.parse(source);
          const previewId = boundPagePsdId(parseGameFlowDocument(doc.getText()), doc.uri, target);
          const psd = await this.psd.openCustomDocument(target, { backupId: recovery?.backups?.find(item => item.source === source)?.id, untitledDocumentData: undefined }, cancellation, { previewId });
          doc.psds.set(source, psd); if (source === last) doc.currentPsd = psd;
        } catch (error) { if (recovery) throw error; void vscode.window.showWarningMessage(`未能重开上次的 PSD：${explain(error)}`); }
      }
      if (cancellation.isCancellationRequested) throw new vscode.CancellationError();
      return doc;
    } catch (error) { doc.dispose(); throw error; }
  }
  private access(owner: WorkbenchDocument): CanvasDocumentAccess {
    return { onDidChange: this.uriChanges.event, open: async uri => this.documents.get(uri.toString()) ?? vscode.workspace.openTextDocument(uri), apply: (updates, pageId) => this.apply(owner, updates, pageId) };
  }
  private nativeEdit(event: vscode.CustomDocumentEditEvent<WorkbenchDocument>, id = Symbol()) {
    const doc = event.document, previous = doc.nativeUndo;
    let next: symbol | undefined;
    doc.nativeUndo = id; doc.nativeRedo = undefined;
    this.changes.fire({ ...event,
      undo: async () => { await event.undo(); next = doc.nativeRedo; doc.nativeUndo = previous; doc.nativeRedo = id; },
      redo: async () => { await event.redo(); doc.nativeUndo = id; doc.nativeRedo = next; }
    });
  }
  async scopedHistory(doc: WorkbenchDocument, scope: HistoryScope, action: HistoryAction) {
    const entry = doc.history.peek(scope, action);
    if (!entry) return;
    const change = entry.change;
    // Use the native cursor when it points to this edit, including its saved/clean marker.
    const native = action === change.forward ? "redo" : "undo";
    if (this.activeDocument === doc && change.nativeId === (native === "undo" ? doc.nativeUndo : doc.nativeRedo)) {
      await vscode.commands.executeCommand(native);
      return;
    }
    const updates = change.updates.map(({ document, before, after }) => {
      const current = document.getText(), from = action === "undo" ? after : before, to = action === "undo" ? before : after;
      const text = current === from ? to : serializeGameFlowDocument(replayCanvasChange(
        parseGameFlowDocument(current), parseGameFlowDocument(from), parseGameFlowDocument(to)));
      return { document, version: document.version, text };
    });
    await this.apply(doc, updates, scope, { entry, action });
  }
  async apply(owner: WorkbenchDocument, updates: { document: CanvasText; version: number; text: string }[], scope: HistoryScope = null,
    replay?: { entry: HistoryEntry<WorkbenchChange>; action: HistoryAction }) {
    const changes = updates.filter(update => update.text !== update.document.getText()).map(update => ({ ...update, before: update.document.getText() }));
    if (!changes.length) return;
    const history = owner.history;
    const forward = replay?.action ?? "redo";
    const change: WorkbenchChange = { nativeId: Symbol(), forward, updates: changes.map(change => ({
      document: change.document, before: forward === "redo" ? change.before : change.text, after: forward === "redo" ? change.text : change.before
    })) };
    const set = async (forward: boolean, initial = false) => {
      const desired = (change: typeof changes[number]) => forward ? change.text : change.before;
      if (!initial && changes.every(change => change.document.getText() === desired(change))) return;
      for (const change of changes) {
        if (change.document.getText() !== (forward ? change.before : change.text) || initial && change.document.version !== change.version) throw new Error("文档在应用期间变化，本次修改未覆盖新内容。");
      }
      const edit = new vscode.WorkspaceEdit();
      for (const change of changes) if (!(change.document instanceof WorkbenchDocument)) {
        const document = change.document as vscode.TextDocument;
        edit.replace(document.uri, new vscode.Range(document.positionAt(0), document.positionAt(document.getText().length)), desired(change));
      }
      if (edit.size && !await vscode.workspace.applyEdit(edit)) throw new Error("未能应用到源组件，本地覆盖已保留。");
      for (const change of changes) if (change.document instanceof WorkbenchDocument) {
        change.document.replace(desired(change)); this.uriChanges.fire(change.document.uri);
      }
    };
    await set(true, true);
    const entry = replay?.entry ?? history.record(scope, change);
    if (replay) { entry.change = change; history.moved(entry, forward); }
    const affected = new Set([owner, ...changes.map(update => update.document).filter((doc): doc is WorkbenchDocument => doc instanceof WorkbenchDocument)]);
    const refresh = async () => {
      for (const doc of affected) { await doc.refresh(); this.checkpoint(doc); }
    };
    const travel = async (redo: boolean) => {
      await set(redo);
      entry.change = change; history.moved(entry, redo ? forward : opposite(forward));
      await refresh();
    };
    for (const doc of affected) this.nativeEdit({ document: doc, label: doc === owner ? "修改工作台" : "应用源组件修改",
      undo: () => travel(false), redo: () => travel(true) }, change.nativeId);
    await refresh();
  }
  private async finishPsdEdits(current: PsdDocument, reloading: boolean, token: vscode.CancellationToken, checkBinding?: () => void) {
    await this.psd.flush(current);
    if (!current.model.dirty) return true;
    const save = reloading ? "保存副本并打开" : "保存并打开";
    const answer = await vscode.window.showWarningMessage(
      reloading ? "磁盘上的 PSD 或配置已更新。是否将当前切图修改保存为副本后打开新版本？" : "切换 PSD 前是否保存当前切图修改？",
      { modal: true }, save, "不保存并打开");
    if (!answer) return false;
    checkBinding?.();
    if (answer === save) {
      if (reloading) return this.psd.copy(current);
      await this.psd.saveCustomDocument(current, token);
      if (current.model.dirty) throw new Error("保存期间出现了新的切图修改，请再次保存。");
    } else if (!reloading) {
      await this.psd.discardForSwitch(current);
    }
    return true;
  }
  async openPsd(doc: WorkbenchDocument, uri?: vscode.Uri, checkBinding?: () => void) {
    if (!uri) uri = (await vscode.window.showOpenDialog({ canSelectMany: false, filters: { Photoshop: ["psd"] }, openLabel: "在工作台打开 PSD" }))?.[0];
    if (!uri || doc.disposed) return;
    if (!/\.psd$/i.test(uri.path)) throw new Error("请选择 PSD 文件。");
    const source = uri.toString();
    if (this.psd.documents.has(source) && !doc.psds.has(source)) throw new Error("此 PSD 已在其他工作台或编辑器中打开，请先关闭该会话。");
    if (doc.psds.size >= 32 && !doc.psds.has(source)) throw new Error("本工作台已打开过 32 份 PSD，请保存并重新打开工作台。");
    const cancellation = new vscode.CancellationTokenSource();
    let psd = doc.psds.get(source);
    try {
      const reload = psd && await this.psd.diskChanged(psd);
      if (psd && reload) {
        if (!await this.finishPsdEdits(psd, true, cancellation.token, checkBinding)) return;
        checkBinding?.();
        await this.psd.reloadFromDisk(psd, cancellation.token, boundPagePsdId(parseGameFlowDocument(doc.getText()), doc.uri, uri));
      }
      if (psd && psd === doc.currentPsd) {
        checkBinding?.();
        for (const panel of doc.panels) await panel.webview.postMessage({ type: "psdEditorReveal" } satisfies PsdEditorMessage);
        return;
      }
      if (doc.currentPsd && !await this.finishPsdEdits(doc.currentPsd, false, cancellation.token, checkBinding)) return;
      psd ??= await this.psd.openCustomDocument(uri, { backupId: undefined, untitledDocumentData: undefined }, cancellation.token,
        { previewId: boundPagePsdId(parseGameFlowDocument(doc.getText()), doc.uri, uri) });
    }
    finally { cancellation.dispose(); }
    if (doc.disposed) { psd.dispose(); return; }
    checkBinding?.();
    doc.attachment?.dispose(); doc.psds.set(source, psd); doc.currentPsd = psd;
    for (const panel of doc.panels) {
      doc.attachment = this.psd.attach(psd, panel, () => this.openPsd(doc));
      await panel.webview.postMessage({ type: "psdEditorReveal" } satisfies PsdEditorMessage);
      await this.psd.initialize(psd, panel);
    }
    await this.context.workspaceState.update(this.stateKey(doc.uri), source); this.checkpoint(doc);
  }
  async resolveCustomEditor(doc: WorkbenchDocument, panel: vscode.WebviewPanel): Promise<void> {
    const cameraKey = `gameflow.overviewCamera.${doc.uri.toString()}`;
    configureGameFlowWebview(panel.webview, this.context.extensionUri, doc.uri.fsPath, "prototype", this.context.extension.packageJSON.version);
    this.psd.attachRenderer(panel, hash => this.pagePsds.renderSource(doc, hash));
    doc.panels.add(panel);
    const settings = this.psd.settings.attach(panel, doc.uri);
    const updates = attachExtensionUpdates(panel, this.psd.updates);
    const references = new CanvasReferenceController(doc, panel.webview, this.access(doc));
    const boundPsds = new PagePsdWatcher(doc.uri, panel);
    const exportedDirectories = new Set<string>();
    const notifyExports = () => {
      if (!panel.visible) return;
      for (const directory of exportedDirectories)
        void panel.webview.postMessage({ type: "sliceResourcesChanged", directory } satisfies HostToWebviewMessage);
      exportedDirectories.clear();
    };
    const exports = vscode.Disposable.from(this.psd.onDidExportSlices(directory => {
      exportedDirectories.add(directory);
      notifyExports();
    }), panel.onDidChangeViewState(notifyExports));
    const checkPrefabExport = (pageId: unknown, fromPsd = false) => {
      const current = parseGameFlowDocument(doc.getText());
      const page = current.pages.find(item => item.id === pageId);
      if (!page) throw new Error("找不到要导出预制体的原型。");
      const issue = prefabExportDirectoryError(current.exportDirectory) ?? prefabExportNameIssue(current, page, fromPsd ? undefined : references.loadedSources);
      if (issue) throw new Error(issue);
    };
    const snapshot = async (kind: "init" | "documentChanged" = "documentChanged") => {
      try {
        const document = parseGameFlowDocument(doc.getText());
        boundPsds.update(document.pages);
        const savedCamera = kind === "init" ? this.context.globalState.get(cameraKey) : undefined;
        await panel.webview.postMessage({ type: kind, document, documentVersion: doc.version, dirty: doc.dirty, history: doc.history.availability(), ...(kind === "init" ? { resourceName: doc.uri.path.split("/").pop()!, previewGeneration: previewCacheGeneration(), overviewCamera: isPrototypeCamera(savedCamera) ? savedCamera : undefined } : {}) } as HostToWebviewMessage);
        void references.refresh(document);
      } catch (error) { await panel.webview.postMessage({ type: "documentError", message: "当前文档不是有效的 GameFlow 文档。", details: [explain(error)] } satisfies HostToWebviewMessage); }
    };
    doc.refreshers.add(snapshot);
    if (doc.currentPsd) doc.attachment = this.psd.attach(doc.currentPsd, panel, () => this.openPsd(doc));
    let psdImport: { id: string; uri: vscode.Uri; hash: string; version: number } | undefined;
    const subscription = panel.webview.onDidReceiveMessage(async (raw: unknown) => {
      if (isPsdEditorRequest(raw) || !isWebviewToHostMessage(raw)) return;
      if (raw.type === "rememberOverviewCamera") {
        const { x, y, zoom } = raw.camera;
        try { await this.context.globalState.update(cameraKey, { x, y, zoom }); }
        catch (error) { console.warn("GameFlow could not persist the overview camera", explain(error)); }
        return;
      }
      try {
        if (raw.type === "ready") {
          if (doc.canvasDirty && !doc.announced) {
            doc.announced = true;
            const before = doc.baseline, after = doc.getText(), nativeId = Symbol();
            const history = doc.history;
            const change: WorkbenchChange = { nativeId, forward: "redo", updates: [{ document: doc, before, after }] };
            const entry = history.record(null, change);
            const restore = async (action: HistoryAction) => {
              doc.replace(action === "undo" ? before : after);
              entry.change = change; history.moved(entry, action); await doc.refresh(); this.checkpoint(doc);
            };
            this.nativeEdit({ document: doc, label: "恢复工作台草稿", undo: () => restore("undo"), redo: () => restore("redo") }, nativeId); this.checkpoint(doc);
          }
          await snapshot("init");
          if (doc.uri.scheme === "file") {
            void canvasVersionControls(doc.uri.fsPath).then(repositories => {
              if (!doc.disposed) void panel.webview.postMessage({ type: "canvasVersionControls", repositories } satisfies HostToWebviewMessage);
            });
          }
          this.navigation.ready(doc.uri, panel);
          for (const psd of doc.psds.values()) if (psd !== doc.currentPsd) this.psd.announce(psd);
        } else if (raw.type === "pageVersionChanges") {
          const response = { type: "pageVersionChangesResult", requestId: raw.requestId } as const;
          try {
            if (doc.uri.scheme !== "file") throw new Error("当前原型没有本地工作副本。");
            const current = parseGameFlowDocument(doc.getText());
            const source = await readCanvasVersion(doc.uri.fsPath, raw.repository);
            const baseline = source === undefined ? undefined : parseGameFlowDocument(source.replace(/^\uFEFF/, ""));
            const pages = canvasVersionPages(current, raw.pageId, baseline);
            await panel.webview.postMessage({ ...response, ...pages } satisfies HostToWebviewMessage);
          } catch (error) {
            await panel.webview.postMessage({ ...response, error: explain(error) } satisfies HostToWebviewMessage);
          }
        } else if (raw.type === "revealPageBinding") {
          try {
            const page = parseGameFlowDocument(doc.getText()).pages.find(item => item.id === raw.pageId);
            if (!page) throw new Error("找不到所选页面。");
            await this.psd.settings.revealPageBinding(doc.uri, page, raw);
          } catch (error) { void vscode.window.showErrorMessage(explain(error)); }
        } else if (raw.type === "psdImportSource") {
          const source = await this.pagePsds.importSource(doc, raw.pageId);
          await panel.webview.postMessage({ type: "psdImportSourceResult", requestId: raw.requestId, ...source } satisfies HostToWebviewMessage);
        } else if (raw.type === "choosePsdImport") {
          const response = { type: "psdImportChoice", requestId: raw.requestId } as const;
          psdImport = undefined;
          try {
            if (doc.uri.scheme === "untitled") throw new Error("请先保存画布，PSD 将复制到画布目录。");
            const version = doc.version;
            const uri = (await vscode.window.showOpenDialog({ canSelectMany: false, filters: { Photoshop: ["psd"] },
              openLabel: "从 PSD 导入原型", defaultUri: vscode.Uri.joinPath(doc.uri, "..") }))?.[0];
            if (!uri) { await panel.webview.postMessage(response); return; }
            const bytes = await readPsdForImport(uri);
            psdImport = { id: raw.requestId, uri, hash: bytesHash(bytes), version };
            await panel.webview.postMessage({ ...response, name: posix.basename(uri.path), base64: Buffer.from(bytes).toString("base64") } satisfies HostToWebviewMessage);
          } catch (error) {
            await panel.webview.postMessage({ ...response, error: explain(error) } satisfies HostToWebviewMessage);
          }
        } else if (raw.type === "commitPsdImport") {
          const response = { type: "psdImportCommitted", requestId: raw.requestId } as const;
          const selected = psdImport?.id === raw.selectionId ? psdImport : undefined;
          if (selected) psdImport = undefined;
          try {
            if (!selected) throw new Error("PSD 导入选择已失效，请重新选择文件。");
            const page = await doc.enqueue(async () => {
              const check = () => {
                if (doc.disposed || !doc.panels.has(panel) || doc.version !== selected.version)
                  throw new Error("画布在导入期间已变化，请重新导入。");
              };
              check();
              const current = parseGameFlowDocument(doc.getText());
              const candidate = { ...current, schemaVersion: GAMEFLOW_SCHEMA_VERSION, pages: [...current.pages, raw.page] };
              const validation = validateGameFlowDocument(candidate);
              if (!validation.ok) throw new Error(validation.errors.join("；"));
              const binding = await persistPsdImport(doc.uri, selected.uri, selected.hash, async artPsd => {
                check();
                const text = serializeGameFlowDocument({ ...candidate, pages: [...current.pages, { ...raw.page, artPsd }] });
                await this.apply(doc, [{ document: doc, version: selected.version, text }], null);
              });
              return { ...raw.page, artPsd: binding };
            });
            await panel.webview.postMessage({ ...response, page } satisfies HostToWebviewMessage);
          } catch (error) {
            await panel.webview.postMessage({ ...response, error: explain(error) } satisfies HostToWebviewMessage);
          }
        } else if (raw.type === "pagePsd") {
          const result = await this.pagePsds.handle(doc, raw, references.componentPsdAccess(), panel);
          if (raw.action === "syncCopy" && result.draft && result.source === raw.expected?.source) {
            for (const owner of this.documents.values()) for (const view of owner.panels)
              void view.webview.postMessage({ type: "pagePsdChanged", documentId: result.draft.documentId } satisfies HostToWebviewMessage);
          }
          await panel.webview.postMessage(result);
        } else if (raw.type === "psdOutput") {
          try {
            const saved = await saveWorkbenchOutput(doc, raw);
            await panel.webview.postMessage({ type:"psdOutputResult",requestId:raw.requestId,saved } satisfies HostToWebviewMessage);
          } catch (error) { await panel.webview.postMessage({ type:"psdOutputResult",requestId:raw.requestId,saved:false,error:explain(error) } satisfies HostToWebviewMessage); }
        } else if(raw.type==="prefabInspect") {
          try {
            const version=doc.version;
            const snapshot=await inspectPrefabFile(this.psd.settings,raw.target,raw.images);
            await panel.webview.postMessage({type:"prefabInspectResult",requestId:raw.requestId,snapshot:{...snapshot,version}} satisfies HostToWebviewMessage);
          } catch(error) {await panel.webview.postMessage({type:"prefabInspectResult",requestId:raw.requestId,error:explain(error)} satisfies HostToWebviewMessage);}
        } else if(raw.type==="prefabCommit") {
          try {
            const check=()=>{if(doc.disposed || doc.version!==raw.baseVersion || raw.document.documentId!==parseGameFlowDocument(doc.getText()).documentId) throw new Error("原型已变化，请重新比较。");};
            check();
            if (raw.guard.source !== "prefab") checkPrefabExport(raw.batch.prefab._$id, raw.guard.source === "psd");
            const text=serializeGameFlowDocument(raw.document);
            const count=await exportPrefab(this.psd.settings,raw.batch,raw.guard,raw.root,async()=>{
              check();
              if(raw.guard.source!=="psd") await this.apply(doc,[{document:doc,version:raw.baseVersion,text}],raw.scope);
            });
            await panel.webview.postMessage({type:"prefabExportResult",requestId:raw.requestId,count} satisfies HostToWebviewMessage);
          } catch(error) {await panel.webview.postMessage({type:"prefabExportResult",requestId:raw.requestId,error:explain(error)} satisfies HostToWebviewMessage);}
        } else if (raw.type === "prefabExport") {
          try {
            checkPrefabExport(raw.batch.prefab._$id);
            await panel.webview.postMessage({ type: "prefabExportResult", requestId: raw.requestId, count: await exportPrefab(this.psd.settings, raw.batch) } satisfies HostToWebviewMessage);
          }
          catch (error) { await panel.webview.postMessage({ type: "prefabExportResult", requestId: raw.requestId, error: explain(error) } satisfies HostToWebviewMessage); }
        } else if (raw.type === "pagePreviewCache") {
          const cached = await pagePreviewCache(this.context.globalStorageUri.fsPath, doc.uri.toString(), raw.digest, raw.png, raw.generation, raw.checkerboard);
          await panel.webview.postMessage({ type: "pagePreviewCacheResult", requestId: raw.requestId, ...cached } satisfies HostToWebviewMessage);
        } else if (raw.type === "sliceResources") {
          await panel.webview.postMessage({ type: "sliceResourcesResult", requestId: raw.requestId, resources: await readWorkbenchSlices(this.psd.settings, raw.paths) } satisfies HostToWebviewMessage);
        } else if (raw.type === "workbenchFlushed") doc.flushes.get(raw.requestId)?.();
        else if (raw.type === "openPsdEditor") { if (!doc.currentPsd) await this.openPsd(doc); }
        else if (raw.type === "chooseCanvasSource") await references.choose();
        else if (raw.type === "loadCanvasSource") await references.choose(raw);
        else if (raw.type === "openCanvasSource") await references.open(raw.source);
        else if (raw.type === "openPrototype" || raw.type === "returnToPrototype") {
          try { await this.navigation.navigate(doc, references.loadedSources, raw); }
          catch (error) {
            await panel.webview.postMessage({ type: "prototypeNavigationError", reason: explain(error) } satisfies HostToWebviewMessage);
            if (!panel.visible) void vscode.window.showErrorMessage(explain(error));
          }
        }
        else if (raw.type === "applyCanvasOverrides") {
          await references.apply(raw.request, raw.expectedSources, raw.baseVersion); await snapshot();
          await panel.webview.postMessage({ type: "commandCompleted", action: "applyCanvas", requestId: raw.requestId } satisfies HostToWebviewMessage);
        } else if (raw.type === "save" || raw.type === "history") {
          if (raw.type === "history" && raw.scope !== undefined) {
            try { await this.scopedHistory(doc, raw.scope, raw.action); }
            catch (error) { await panel.webview.postMessage({ type: "historyError", reason: explain(error) } satisfies HostToWebviewMessage); }
          } else await vscode.commands.executeCommand(raw.type === "save" ? "workbench.action.files.save" : raw.action);
          await snapshot(); await panel.webview.postMessage({ type: "commandCompleted", action: raw.type === "save" ? "save" : raw.action } satisfies HostToWebviewMessage);
        } else if (raw.type === "replaceDocument") {
          if (raw.baseVersion !== doc.version) throw new Error("文档已在其他位置更新，画布已刷新到最新版本。");
          const validation = validateGameFlowDocument(raw.document);
          if (!validation.ok) throw new Error(validation.errors.join("；"));
          await this.apply(doc, [{ document: doc, version: raw.baseVersion, text: serializeGameFlowDocument(validation.document) }], raw.scope); await snapshot();
        }
      } catch (error) {
        await panel.webview.postMessage({ type: "updateRejected", reason: explain(error), currentVersion: doc.version } satisfies HostToWebviewMessage);
        void vscode.window.showErrorMessage(explain(error));
      }
    });
    const watcher = vscode.workspace.createFileSystemWatcher(new vscode.RelativePattern(vscode.Uri.joinPath(doc.uri, ".."), doc.uri.path.split("/").pop()!));
    const changed = watcher.onDidChange(async () => {
      try {
        const text = await read(doc.uri), hash = bytesHash(new TextEncoder().encode(text));
        if (hash === doc.diskHash) return;
        if (!doc.canvasDirty) { doc.resetHistory(); doc.replace(text); doc.baseline = text; doc.diskHash = hash; this.uriChanges.fire(doc.uri); await doc.refresh(); }
      } catch { /* Save reports conflicts without replacing the in-memory draft. */ }
    });
    panel.onDidDispose(() => { this.navigation.close(doc.uri, panel); exports.dispose(); boundPsds.dispose(); updates.dispose(); settings.dispose(); subscription.dispose(); watcher.dispose(); changed.dispose(); references.dispose(); doc.refreshers.delete(snapshot); doc.panels.delete(panel); });
  }
  async flush(doc: WorkbenchDocument) {
    if (doc.panels.size) {
      const requestId = crypto.randomUUID(); let timeout: ReturnType<typeof setTimeout> | undefined;
      try {
        await new Promise<void>((resolve, reject) => {
          doc.flushes.set(requestId, resolve); timeout = setTimeout(() => reject(new Error("工作台修改尚未完成同步，草稿已保留。")), 10000);
          for (const panel of doc.panels) void panel.webview.postMessage({ type: "workbenchFlush", requestId } satisfies HostToWebviewMessage);
        });
      } finally { if (timeout) clearTimeout(timeout); doc.flushes.delete(requestId); }
    }
    if (doc.currentPsd) await this.psd.flush(doc.currentPsd);
  }
  async saveCustomDocument(doc: WorkbenchDocument, cancellation: vscode.CancellationToken): Promise<void> {
    await this.flush(doc);
    await doc.enqueue(async () => {
      if (cancellation.isCancellationRequested) throw new vscode.CancellationError();
      let diskText = await optional(doc.uri);
      const saved = doc.canvasDirty || diskText === undefined ? doc.getText() : undefined;
      if (saved !== undefined) {
        parseGameFlowDocument(saved);
        diskText = await reviewCanvasSave(doc, saved, diskText, cancellation);
      }
      const dirtyPsds = [...doc.psds.values()].filter(psd => psd.model.dirty);
      for (const psd of dirtyPsds) await this.psd.saveCustomDocument(psd, cancellation);
      if (saved !== undefined) {
        if (dirtyPsds.length) diskText = await reviewCanvasSave(doc, saved, await optional(doc.uri), cancellation, diskText);
        if (diskText !== saved) await writeCanvas(doc.uri, saved, diskText === undefined);
        doc.baseline = saved;
        doc.diskHash = bytesHash(new TextEncoder().encode(saved));
      }
      if (doc.dirty) throw new Error("保存期间出现了新修改，请再次保存。");
      await remove(doc.cache); await doc.refresh();
    });
  }
  async revertCustomDocument(doc: WorkbenchDocument, cancellation: vscode.CancellationToken): Promise<void> {
    await doc.enqueue(async () => {
      const text = await optional(doc.uri) ?? doc.baseline; doc.resetHistory(); doc.replace(text); doc.baseline = text; doc.diskHash = bytesHash(new TextEncoder().encode(text));
      for (const psd of doc.psds.values()) await this.psd.revertCustomDocument(psd, cancellation);
      await remove(doc.cache); this.uriChanges.fire(doc.uri); await doc.refresh();
    });
  }
  async saveCustomDocumentAs(doc: WorkbenchDocument, destination: vscode.Uri, cancellation: vscode.CancellationToken): Promise<void> {
    if (destination.toString() === doc.uri.toString()) return this.saveCustomDocument(doc, cancellation);
    if (!/\.gameflow\.json$/i.test(destination.path)) throw new Error("工作台另存为需要 .gameflow.json 后缀。");
    await this.flush(doc);
    if (cancellation.isCancellationRequested) throw new vscode.CancellationError();
    if (vscode.workspace.textDocuments.some(text => text.uri.toString() === destination.toString() && text.isDirty) || this.documents.get(destination.toString())?.dirty) throw new Error("目标文件有未保存修改。");
    for (const psd of doc.psds.values()) if (psd.model.dirty) await this.psd.saveCustomDocument(psd, cancellation);
    const saved = serializeGameFlowDocument(rebasePagePsds(parseGameFlowDocument(doc.getText()), doc.uri, destination)); await write(destination, saved); doc.baseline = doc.getText();
    await this.context.workspaceState.update(this.stateKey(destination), doc.currentPsd?.uri.toString()); await remove(doc.cache);
  }
  async backupCustomDocument(doc: WorkbenchDocument, context: vscode.CustomDocumentBackupContext, cancellation: vscode.CancellationToken): Promise<vscode.CustomDocumentBackup> {
    await this.flush(doc);
    const backups: { source: string; id: string }[] = [];
    try {
      for (const psd of doc.psds.values()) {
        const backup = await this.psd.backupCustomDocument(psd, { destination: context.destination.with({ path: `${context.destination.path}.psd-${backups.length}` }) }, cancellation);
        backups.push({ source: psd.uri.toString(), id: backup.id });
      }
      await write(context.destination, JSON.stringify({ ...this.envelope(doc), backups } satisfies Checkpoint));
    } catch (error) { for (const backup of backups) await remove(vscode.Uri.parse(backup.id)); throw error; }
    return { id: context.destination.toString(), delete: async () => { for (const backup of backups) await remove(vscode.Uri.parse(backup.id)); await remove(context.destination); } };
  }
}

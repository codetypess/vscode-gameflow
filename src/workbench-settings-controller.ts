import * as vscode from "vscode";
import { isPanelWidthMessage, panelMinimum, panelWidthKey, type PanelMode, type PanelSide } from "../shared/panel-width";
import { DESIGN_SIZE_KEY, EXPORT_SETTINGS_KEY, LEGACY_RESOURCE_DIRECTORY_KEY, isDesignSize, isWorkbenchSettingsRequest, readExportSettings, type DesignSize, type SettingsDirectoryKind, type WorkbenchSettings, type WorkbenchSettingsResult } from "../shared/workbench-settings";
import { readProject, relativeRoot, resolveRoot, WORKSPACE_SUFFIX, workspaceFilters, writeProject, type ProjectSettings } from "./gameflow-workspace";
import { CUSTOM_IMAGE_DIRECTORY_KEY, customImageMime, listCustomImages } from "../shared/custom-images";
import { customImageReader } from "./custom-image-directory";
import type { GameFlowPage } from "../shared/model";
import type { RevealPageBindingRequest } from "../shared/protocol";
import { splitPsdBindingSource } from "../shared/psd-binding-source";

const ACTIVE_PROJECT_KEY = "gameflow.activeProject";
const directoryLabels = { resources: "资源导出根目录", prefabs: "预制体导出根目录", customImages: "自定义图片目录" };

function legacyRoot(value?: string) {
  if (!value) return undefined;
  const uri = vscode.Uri.parse(value, true);
  if (!uri.scheme || !uri.path.startsWith("/") || uri.query || uri.fragment) throw new Error("工作台导出目录路径无效，请重新选择目录。");
  return uri;
}

import { clearPagePreviews } from "./page-preview-cache";

export class WorkbenchSettingsController implements vscode.Disposable {
  private readonly cleared = new vscode.EventEmitter<string>();
  private readonly changes = new vscode.EventEmitter<WorkbenchSettings>();
  private operations: Promise<unknown> = Promise.resolve();
  constructor(
    private readonly context: Pick<vscode.ExtensionContext, "workspaceState" | "globalState"> & Partial<Pick<vscode.ExtensionContext, "globalStorageUri">>,
    private readonly pickDirectory: typeof vscode.window.showOpenDialog = options => vscode.window.showOpenDialog(options),
    private readonly revealInFileManager: (uri: vscode.Uri) => Thenable<unknown> = uri => vscode.commands.executeCommand("revealFileInOS", uri)
  ) {}
  private get project() {
    const value = this.context.workspaceState.get<string>(ACTIVE_PROJECT_KEY);
    return value ? vscode.Uri.parse(value, true) : undefined;
  }
  private legacySettings() {
    return readExportSettings(this.context.workspaceState.get(EXPORT_SETTINGS_KEY), this.context.workspaceState.get<string>(LEGACY_RESOURCE_DIRECTORY_KEY));
  }
  private customDirectory() { return legacyRoot(this.context.workspaceState.get<string>(CUSTOM_IMAGE_DIRECTORY_KEY)); }
  private localDesignSize() {
    const size = this.context.workspaceState.get(DESIGN_SIZE_KEY);
    return isDesignSize(size) ? size : undefined;
  }
  private async projectLocations(project: vscode.Uri | undefined) {
    if (!project) {
      const legacy = this.legacySettings();
      return { resources: legacyRoot(legacy.resources), prefabs: legacyRoot(legacy.prefabs), designSize: this.localDesignSize() };
    }
    const { settings } = await readProject(project);
    return {
      resources: settings.resources ? resolveRoot(project, settings.resources) : undefined,
      prefabs: settings.prefabs ? resolveRoot(project, settings.prefabs) : undefined,
      designSize: settings.designSize
    };
  }
  async directories(project = this.project) {
    const { resources, prefabs } = await this.projectLocations(project);
    return { resources, prefabs };
  }
  async snapshot(project = this.project): Promise<WorkbenchSettings> {
    const { resources, prefabs, designSize } = await this.projectLocations(project);
    const width = (mode: PanelMode, side: PanelSide) => {
      const value = this.context.globalState.get<number>(panelWidthKey(mode, side));
      return typeof value === "number" && Number.isSafeInteger(value) && value >= panelMinimum[mode] ? value : panelMinimum[mode];
    };
    return {
      projectFile: project?.fsPath, designSize, resourceDirectory: resources?.fsPath, prefabDirectory: prefabs?.fsPath, customImageDirectory: this.customDirectory()?.fsPath,
      panelWidths: { prototype: { left: width("prototype", "left"), right: width("prototype", "right") }, slice: { left: width("slice", "left"), right: width("slice", "right") } }
    };
  }
  private enqueue<T>(task: () => Promise<T>) {
    const operation = this.operations.then(task);
    this.operations = operation.catch(() => {});
    return operation;
  }
  private async activateProject(project: vscode.Uri) {
    const settings = await this.snapshot(project);
    await this.context.workspaceState.update(ACTIVE_PROJECT_KEY, project.toString());
    this.changes.fire(settings);
    return true;
  }
  createProject(source?: vscode.Uri) {
    return this.enqueue(async () => {
      let folder = vscode.workspace.workspaceFolders?.[0]?.uri;
      if (source) folder = (await vscode.workspace.fs.stat(source)).type & vscode.FileType.Directory ? source : vscode.Uri.joinPath(source, "..");
      const selected = await vscode.window.showSaveDialog({
        title: "创建 GameFlow 项目", saveLabel: "创建项目", filters: workspaceFilters,
        defaultUri: folder && vscode.Uri.joinPath(folder, "新建项目" + WORKSPACE_SUFFIX)
      });
      if (!selected) return false;
      const project = selected.path.toLowerCase().endsWith(WORKSPACE_SUFFIX) ? selected : selected.with({ path: selected.path + WORKSPACE_SUFFIX });
      const settings: ProjectSettings = { version: 1 };
      const skipped: string[] = [];
      if (!this.project) {
        settings.designSize = this.localDesignSize();
        for (const kind of ["resources", "prefabs"] as const) {
          try {
            const uri = legacyRoot(this.legacySettings()[kind]);
            if (uri) settings[kind] = relativeRoot(project, uri);
          } catch { skipped.push(directoryLabels[kind]); }
        }
      }
      await writeProject(project, settings, undefined, selected.path === project.path);
      if (skipped.length) void vscode.window.showWarningMessage("旧设置无法转换为项目相对路径，请重新选择" + skipped.join("和") + "。");
      return this.activateProject(project);
    });
  }
  openProject(uri?: vscode.Uri) {
    return this.enqueue(async () => {
      const project = uri ?? (await vscode.window.showOpenDialog({ filters: workspaceFilters, canSelectMany: false, openLabel: "打开 GameFlow 项目" }))?.[0];
      if (!project) return false;
      return this.activateProject(project);
    });
  }
  setDesignSize(designSize: DesignSize, projectFile?: string) {
    return this.enqueue(async () => {
      const project = this.project;
      if (project?.fsPath !== projectFile) throw new Error("当前 GameFlow 项目已切换，请重新设置设计尺寸。");
      if (project) {
        const { settings, bytes } = await readProject(project);
        await writeProject(project, { ...settings, designSize }, bytes);
      } else {
        await this.context.workspaceState.update(DESIGN_SIZE_KEY, designSize);
      }
      this.changes.fire(await this.snapshot(project));
    });
  }
  private async writeDirectory(kind: SettingsDirectoryKind, uri?: vscode.Uri) {
    if (kind === "customImages") {
      if (uri) await customImageReader(uri).list("");
      await this.context.workspaceState.update(CUSTOM_IMAGE_DIRECTORY_KEY, uri?.toString());
      this.changes.fire(await this.snapshot());
      return;
    }
    const project = this.project;
    if (!project) throw new Error("请先创建或打开 GameFlow 项目。");
    if (uri && !((await vscode.workspace.fs.stat(uri)).type & vscode.FileType.Directory)) throw new Error("请选择一个文件夹作为导出目录。");
    const { settings, bytes } = await readProject(project);
    if (uri) settings[kind] = relativeRoot(project, uri); else delete settings[kind];
    await writeProject(project, settings, bytes);
    this.changes.fire(await this.snapshot());
  }
  set(kind: SettingsDirectoryKind, uri?: vscode.Uri) {
    return this.enqueue(() => this.writeDirectory(kind, uri));
  }
  choose(kind: SettingsDirectoryKind) {
    return this.enqueue(async () => {
      const project = this.project;
      if (!project && kind !== "customImages") throw new Error("请先在工作台设置中创建或打开 GameFlow 项目。");
      const selected = await this.pickDirectory({
        canSelectFiles: false, canSelectFolders: true, canSelectMany: false, openLabel: "选择" + directoryLabels[kind],
        defaultUri: kind === "customImages" ? this.customDirectory() : (await this.directories(project))[kind] ?? (project && vscode.Uri.joinPath(project, ".."))
      });
      if (!selected?.[0]) return false;
      await this.writeDirectory(kind, selected[0]);
      return true;
    });
  }
  async reveal(kind: SettingsDirectoryKind): Promise<void> {
    const label = directoryLabels[kind];
    const uri = kind === "customImages" ? this.customDirectory() : (await this.directories())[kind];
    if (!uri) throw new Error(`请先在工作台设置中选择${label}。`);
    let stat: vscode.FileStat;
    try { stat = await vscode.workspace.fs.stat(uri); }
    catch (error) {
      if (error instanceof vscode.FileSystemError && error.code === "FileNotFound") throw new Error(`${label}不存在，请重新选择。`);
      throw error;
    }
    if (!(stat.type & vscode.FileType.Directory)) throw new Error(`${label}不是文件夹，请重新选择。`);
    await this.revealInFileManager(uri);
  }
  async revealPageBinding(canvas: vscode.Uri, page: GameFlowPage, request: RevealPageBindingRequest) {
    const isPsd = request.kind === "psd";
    const path = isPsd ? page.artPsd?.source : page.prefabSync?.target;
    if (!path || path !== request.expectedPath) throw new Error("页面绑定已变化，请重新定位文件。");
    const root = isPsd ? vscode.Uri.joinPath(canvas, "..") : (await this.directories()).prefabs;
    if (!root) throw new Error("请先在工作台设置中选择预制体导出根目录。");
    const uri = vscode.Uri.joinPath(root, isPsd ? splitPsdBindingSource(path).file : path);
    let stat: vscode.FileStat;
    try { stat = await vscode.workspace.fs.stat(uri); }
    catch (error) {
      if (error instanceof vscode.FileSystemError && error.code === "FileNotFound") throw new Error("找不到绑定文件：" + path);
      throw error;
    }
    if (!(stat.type & vscode.FileType.File)) throw new Error("绑定路径未指向文件：" + path);
    await this.revealInFileManager(uri);
  }
  private imageReader() {
    const directory = this.customDirectory();
    if (!directory) throw new Error("请先在设置中选择自定义图片目录。");
    return customImageReader(directory);
  }
  async listImages() { return listCustomImages(this.imageReader()); }
  async readImage(path: string) {
    const bytes = await this.imageReader().read(path);
    return { path, dataUri: `data:${customImageMime(path)};base64,${Buffer.from(bytes).toString("base64")}` };
  }
  attach(panel: vscode.WebviewPanel, source: vscode.Uri): vscode.Disposable {
    const changes = this.changes.event(settings => { void panel.webview.postMessage({ type: "workbenchSettingsResult", settings } satisfies WorkbenchSettingsResult); });
    const requests = panel.webview.onDidReceiveMessage(async (raw: unknown) => {
      if (!isWorkbenchSettingsRequest(raw) && !isPanelWidthMessage(raw)) return;
      try {
        if (raw.type === "panelWidth") {
          await this.context.globalState.update(panelWidthKey(raw.mode, raw.side), raw.width);
          this.changes.fire(await this.snapshot());
          return;
        }
        let cancelled = false;
        let images: string[] | undefined, image: WorkbenchSettingsResult["image"];
        if (raw.action === "clearPreviews") {
          if (!this.context.globalStorageUri) throw new Error("预览缓存目录不可用。");
          this.cleared.fire(await clearPagePreviews(this.context.globalStorageUri.fsPath));
        } else if (raw.action === "choose") cancelled = !await this.choose(raw.directory);
        else if (raw.action === "openProject") cancelled = !await this.openProject();
        else if (raw.action === "createProject") cancelled = !await this.createProject(source);
        else if (raw.action === "setDesignSize") await this.setDesignSize(raw.designSize, raw.projectFile);
        else if (raw.action === "clear") await this.set(raw.directory);
        else if (raw.action === "reveal") await this.reveal(raw.directory);
        else if (raw.action === "listCustomImages") images = await this.listImages();
        else if (raw.action === "readCustomImage") image = await this.readImage(raw.path);
        await panel.webview.postMessage({ type: "workbenchSettingsResult", requestId: raw.requestId, settings: await this.snapshot(), cancelled, images, image } satisfies WorkbenchSettingsResult);
      } catch (error) {
        let settings: WorkbenchSettings = {}; try { settings = await this.snapshot(); } catch { /* Preserve the original settings diagnostic. */ }
        await panel.webview.postMessage({ type: "workbenchSettingsResult", requestId: raw.type === "workbenchSettings" ? raw.requestId : undefined, settings, error: error instanceof Error ? error.message : String(error) } satisfies WorkbenchSettingsResult);
      }
    });
    const cleared = this.cleared.event(generation => { void panel.webview.postMessage({ type: "previewCacheCleared", generation }); });
    return vscode.Disposable.from(changes, requests, cleared);
  }
  dispose() { this.cleared.dispose(); this.changes.dispose(); }
}

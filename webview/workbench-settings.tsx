import { DialogHeading } from "./components/dialog-heading";
import { useEffect, useRef, useState } from "react";
import { FolderOpen, ImagePlus, Settings } from "lucide-react";
import { DEFAULT_DESIGN_SIZE, MAX_FOREGROUND_IMAGE_BYTES, isDesignSize, type DesignSize, type ForegroundImage, type SettingsDirectoryKind, type WorkbenchSettings, type WorkbenchSettingsAction, type WorkbenchSettingsResult } from "../shared/workbench-settings";
import { MAX_CUSTOM_IMAGE_SIZE, customImageMime, isCustomImagePath } from "../shared/custom-images";
import { isBrowserPreview, postHostMessage } from "./vscode-api";
import { Button } from "./components/ui/button";
import { Input } from "./components/ui/input";
import "./workbench-settings.css";
import { exportDestination, exportDirectoryError, normalizeExportDirectory } from "../shared/export-directory";

interface FileExportSettings { directory?: string; name: string; change(directory: string | undefined): void }

async function readForegroundImage(file: File): Promise<ForegroundImage> {
  if (!isCustomImagePath(file.name)) throw new Error("请选择 PNG、JPG、WebP 或 GIF 图片。");
  if (!file.size || file.size > MAX_FOREGROUND_IMAGE_BYTES) throw new Error("请选择不超过 3 MB 的非空图片。");
  const mime = customImageMime(file.name);
  const dataUri = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(new Error("读取前景图失败，请重新选择。"));
    reader.readAsDataURL(new Blob([file], { type: mime }));
  });
  const image = new Image();
  image.src = dataUri;
  try { await image.decode(); }
  catch { throw new Error("前景图无法解码，请检查文件格式。"); }
  if (image.naturalWidth > MAX_CUSTOM_IMAGE_SIZE || image.naturalHeight > MAX_CUSTOM_IMAGE_SIZE) {
    throw new Error("前景图的宽和高均不能超过 4096 px。");
  }
  return { name: file.name, dataUri, size: file.size, mtime: file.lastModified };
}

export function useWorkbenchSettings() {
  const [settings, setSettings] = useState<WorkbenchSettings>({});
  const [open, setOpen] = useState(false), [busy, setBusy] = useState(false), [error, setError] = useState("");
  const [focus, setFocus] = useState<"resources" | "file" | "customImages">("resources");
  const requests = useRef(new Map<string, (result: WorkbenchSettingsResult) => void>());
  const request = (action: WorkbenchSettingsAction) => new Promise<WorkbenchSettingsResult>(resolve => {
    const requestId = crypto.randomUUID(); requests.current.set(requestId, resolve);
    postHostMessage({ type: "workbenchSettings", requestId, ...action });
  });
  useEffect(() => {
    const listener = ({ data }: MessageEvent<WorkbenchSettingsResult>) => {
      if (data?.type !== "workbenchSettingsResult") return;
      if (data.requestId && !requests.current.has(data.requestId)) return;
      setSettings(data.settings); setError(data.error ?? "");
      if (data.requestId) { requests.current.get(data.requestId)?.(data); requests.current.delete(data.requestId); }
    };
    const showCustomImages = () => { setFocus("customImages"); setOpen(true); setError(""); void request({ action: "read" }); };
    window.addEventListener("gameflow:customImageSettings", showCustomImages);
    window.addEventListener("message", listener); void request({ action: "read" });
    return () => { window.removeEventListener("message", listener); window.removeEventListener("gameflow:customImageSettings", showCustomImages); requests.current.clear(); };
  }, []);
  async function perform(action: WorkbenchSettingsAction | (() => Promise<WorkbenchSettingsAction>)) {
    if (busy) return;
    setBusy(true); setError("");
    try { return await request(typeof action === "function" ? await action() : action); }
    catch (error) { setError(error instanceof Error ? error.message : String(error)); }
    finally { setBusy(false); }
  }
  return {
    settings, open, busy, error, focus,
    show: (field: "resources" | "file" | "customImages" = "resources") => { setFocus(field); setOpen(true); setError(""); void request({ action: "read" }); }, close: () => setOpen(false),
    ensureResources: () => { if (settings.resourceDirectory) return true; setFocus("resources"); setOpen(true); return false; },
    reveal: (directory: SettingsDirectoryKind) => perform({ action: "reveal", directory }),
    choose: (directory: SettingsDirectoryKind) => perform({ action: "choose", directory }),
    clear: (directory: SettingsDirectoryKind) => perform({ action: "clear", directory }),
    setDesignSize: (designSize: DesignSize) => perform({ action: "setDesignSize", designSize, projectFile: settings.projectFile }),
    chooseForegroundImage: (file?: File) => file
      ? perform(async () => ({ action: "setForegroundImage", image: await readForegroundImage(file) }))
      : perform({ action: "chooseForegroundImage" }),
    clearForegroundImage: () => perform({ action: "setForegroundImage", image: null }),
    clearPreviews: () => perform({ action: "clearPreviews" }),
    project: (action: "createProject" | "openProject") => perform({ action })
  };
}
export type WorkbenchSettingsUI = ReturnType<typeof useWorkbenchSettings>;
export function WorkbenchSettingsButton({ settings }: { settings: WorkbenchSettingsUI }) {
  return <Button size="icon" variant="ghost" className="workbench-icon" aria-label="工作台设置" title="工作台设置" onClick={() => settings.show()}><Settings size={15} /></Button>;
}
export function WorkbenchSettingsPanel({ settings, file }: { settings: WorkbenchSettingsUI; file?: FileExportSettings }) {
  return settings.open ? <SettingsDialog settings={settings} file={file} /> : null;
}
function SettingsDialog({ settings, file }: { settings: WorkbenchSettingsUI; file?: FileExportSettings }) {
  const [cleared, setCleared] = useState(false);
  const dialog = useRef<HTMLDialogElement>(null);
  const resources = useRef<HTMLButtonElement>(null);
  const customImages = useRef<HTMLButtonElement>(null);
  const foregroundPicker = useRef<HTMLInputElement>(null);
  const fileDirectory = useRef<HTMLInputElement>(null);
  const [directory, setDirectory] = useState(file?.directory ?? "");
  const [directoryError, setDirectoryError] = useState<string | null>(null);
  const { projectFile, foregroundImage, foregroundImageError } = settings.settings;
  const { width, height } = settings.settings.designSize ?? DEFAULT_DESIGN_SIZE;
  const [designWidth, setDesignWidth] = useState(String(width));
  const [designHeight, setDesignHeight] = useState(String(height));
  const [designSizeError, setDesignSizeError] = useState(false);
  useEffect(() => { setDirectory(file?.directory ?? ""); setDirectoryError(null); }, [file?.directory]);
  useEffect(() => {
    setDesignWidth(String(width));
    setDesignHeight(String(height));
    setDesignSizeError(false);
  }, [projectFile, width, height]);
  const commit = () => {
    if (!file) return true;
    const normalized = normalizeExportDirectory(directory), issue = exportDirectoryError(normalized);
    setDirectoryError(issue);
    if (issue) return false;
    setDirectory(normalized ?? "");
    if (normalized !== file.directory) file.change(normalized);
    return true;
  };
  const close = () => { if (!settings.busy && commit()) settings.close(); };
  const finish = async () => {
    if (settings.busy) return;
    const designSize = { width: Number(designWidth), height: Number(designHeight) };
    if (!isDesignSize(designSize)) {
      setDesignSizeError(true);
      return;
    }
    if (!commit()) return;
    if (designSize.width !== width || designSize.height !== height) {
      const result = await settings.setDesignSize(designSize);
      if (!result || result.error) return;
    }
    settings.close();
  };
  const previewDirectory = normalizeExportDirectory(directory);
  const destination = exportDirectoryError(previewDirectory) ? undefined : exportDestination(settings.settings.prefabDirectory, previewDirectory);
  useEffect(() => {
    dialog.current?.showModal();
    (settings.focus === "file" ? fileDirectory.current : settings.focus === "customImages" ? customImages.current : resources.current)?.focus();
  }, [settings.focus]);
  return <dialog ref={dialog} className="floating-panel workbench-dialog workbench-settings-dialog" aria-labelledby="workbench-settings-title" onCancel={event => { event.preventDefault(); close(); }} onKeyDown={event => event.stopPropagation()}>
    <DialogHeading heading="工作台设置" icon={<Settings size={16} className="shrink-0" aria-hidden="true" />} headingId="workbench-settings-title" closeLabel="关闭工作台设置" onClose={close} />
    <div className="workbench-settings-body">
      {!isBrowserPreview && <div className="workbench-setting">
        <label htmlFor="workbench-project">GameFlow 项目</label>
        <div className="workbench-directory">
          <Input id="workbench-project" readOnly value={settings.settings.projectFile ?? ""} placeholder="尚未打开项目" title={settings.settings.projectFile} />
          <Button variant="secondary" size="sm" disabled={settings.busy} onClick={() => void settings.project("createProject")}>创建</Button>
          <Button variant="secondary" size="sm" disabled={settings.busy} onClick={() => void settings.project("openProject")}>打开</Button>
        </div>
      </div>}
      <div className="workbench-setting">
        <span id="workbench-design-size-label" className="workbench-setting-label">设计尺寸</span>
        <div className="workbench-design-size" role="group" aria-labelledby="workbench-design-size-label" aria-describedby="workbench-design-size-hint">
          <Input type="number" min={1} step={1} aria-label="设计宽度" value={designWidth} disabled={settings.busy} aria-invalid={designSizeError}
            onChange={event => { setDesignWidth(event.target.value); setDesignSizeError(false); }} />
          <span aria-hidden="true">×</span>
          <Input type="number" min={1} step={1} aria-label="设计高度" value={designHeight} disabled={settings.busy} aria-invalid={designSizeError}
            onChange={event => { setDesignHeight(event.target.value); setDesignSizeError(false); }} />
          <span>px</span>
        </div>
        <small id="workbench-design-size-hint">用于新建游戏界面。</small>
        {designSizeError && <p className="psd-warning" role="alert">设计尺寸的宽和高须为正整数。</p>}
      </div>
      <div className="workbench-setting">
        <label htmlFor="workbench-foreground-image">默认前景图</label>
        <div className="workbench-directory">
          <Input id="workbench-foreground-image" readOnly value={foregroundImage?.name ?? ""} placeholder="尚未设置" title={foregroundImage?.name} />
          <input ref={foregroundPicker} hidden type="file" accept=".png,.jpg,.jpeg,.webp,.gif" onChange={event => {
            const file = event.currentTarget.files?.[0];
            event.currentTarget.value = "";
            if (file) void settings.chooseForegroundImage(file);
          }} />
          <Button variant="secondary" size="sm" disabled={settings.busy} aria-label="选择默认前景图" onClick={() => {
            if (isBrowserPreview) foregroundPicker.current?.click();
            else void settings.chooseForegroundImage();
          }}><ImagePlus size={14} />选择</Button>
          <Button variant="ghost" size="sm" disabled={settings.busy || (!foregroundImage && !foregroundImageError)} aria-label="清空默认前景图" onClick={() => void settings.clearForegroundImage()}>清空</Button>
        </div>
        <small>铺在游戏界面的设计外框上，保留图片透明区域。</small>
        {foregroundImageError && <p className="psd-warning" role="alert">{foregroundImageError}</p>}
      </div>
      {([{ kind: "resources", label: "资源导出根目录", path: settings.settings.resourceDirectory }, { kind: "prefabs", label: "预制体导出根目录", path: settings.settings.prefabDirectory }] as const).map(field => <div className="workbench-setting" key={field.kind}>
        <label htmlFor={`workbench-${field.kind}`}>{field.label}</label>
        <div className="workbench-directory"><Input id={`workbench-${field.kind}`} readOnly value={field.path ?? ""} placeholder="尚未设置" title={field.path} /><Button ref={field.kind === "resources" ? resources : undefined} variant="secondary" size="sm" disabled={settings.busy || (!isBrowserPreview && !settings.settings.projectFile)} aria-label={`选择${field.label}`} onClick={() => void settings.choose(field.kind)}><FolderOpen size={14} />选择</Button></div>
        {field.kind === "prefabs" ? <small>预制体保存在此根目录下当前文件指定的子目录。</small> : <small>图片按共享、未分类或独立图集目录保存。</small>}
      </div>)}
      <p className="workbench-settings-note">{isBrowserPreview ? "浏览器中的根目录选择仅在当前会话有效。" : settings.settings.projectFile ? "两个根目录自动保存为相对于项目文件的路径。" : "创建或打开 GameFlow 项目后，即可设置两个导出根目录。"}</p>
      <div className="workbench-setting workbench-file-setting">
        <label htmlFor="workbench-custom-images">自定义图片目录</label>
        <div className="workbench-directory"><Input id="workbench-custom-images" readOnly value={settings.settings.customImageDirectory ?? ""} placeholder="尚未设置" title={settings.settings.customImageDirectory} /><Button ref={customImages} variant="secondary" size="sm" disabled={settings.busy} aria-label="选择自定义图片目录" onClick={() => void settings.choose("customImages")}><FolderOpen size={14} />选择</Button><Button variant="ghost" size="sm" disabled={settings.busy || !settings.settings.customImageDirectory} aria-label="清空自定义图片目录" onClick={() => void settings.clear("customImages")}>清空</Button></div>
        <small>从此目录及子目录读取 PNG、JPG、WebP、GIF。{isBrowserPreview ? "目录仅在当前会话有效。" : "目录仅在本机记忆。"}选中的图片随原型保存。</small>
      </div>
      {file ? <div className="workbench-setting workbench-file-setting">
        <strong>当前文件</strong><small title={file.name}>{file.name}</small>
        <label htmlFor="workbench-export-directory">导出目录</label>
        <Input ref={fileDirectory} id="workbench-export-directory" value={directory} placeholder="例如 ui/login" aria-invalid={!!directoryError} aria-describedby="workbench-export-directory-hint" maxLength={512}
          onChange={event => { setDirectory(event.target.value); setDirectoryError(null); }} onBlur={commit}
          onKeyDown={event => { if (event.key === "Enter") { event.preventDefault(); event.currentTarget.blur(); } else if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); setDirectory(file.directory ?? ""); setDirectoryError(null); } }} />
        {destination ? <small className="workbench-export-destination" title={destination}>实际导出到：{destination}</small> : null}
        <small id="workbench-export-directory-hint">导出预制体前必须填写此目录，随 GameFlow 文件保存。PSD 图片按图集目录单独分类。</small>
        {directoryError ? <p className="psd-warning" role="alert">{directoryError}</p> : null}
      </div> : null}
      <div className="workbench-setting workbench-file-setting">
        <Button variant="secondary" size="sm" disabled={settings.busy} onClick={async () => {
          setCleared(false);
          const result = await settings.clearPreviews();
          if (result && !result.error) setCleared(true);
        }}>清除所有预览缓存</Button>
        <small role="status">{cleared ? "已清除，打开的画板将重新生成预览。" : "清除所有原型文件的整页预览图片。"}</small>
      </div>
      {settings.error ? <p className="psd-warning" role="alert">{settings.error}</p> : null}
    </div>
    <footer><Button variant="secondary" disabled={settings.busy} onClick={() => void finish()}>完成</Button></footer>
  </dialog>;
}

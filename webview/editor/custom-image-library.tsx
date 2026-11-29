import { useEffect, useRef, useState } from "react";
import { MAX_CUSTOM_IMAGE_BYTES, MAX_CUSTOM_IMAGE_SIZE, type CustomImage } from "../../shared/custom-images";
import type { WorkbenchSettingsAction, WorkbenchSettingsResult } from "../../shared/workbench-settings";
import { postHostMessage } from "../vscode-api";
import { Button } from "../components/ui/button";

function request(action: WorkbenchSettingsAction, signal: AbortSignal): Promise<WorkbenchSettingsResult> {
  return new Promise((resolve, reject) => {
    const requestId = crypto.randomUUID();
    const finish = (error?: Error, result?: WorkbenchSettingsResult) => {
      window.removeEventListener("message", receive); signal.removeEventListener("abort", abort); clearTimeout(timer);
      if (error) reject(error); else resolve(result!);
    };
    const receive = ({ data }: MessageEvent<WorkbenchSettingsResult>) => {
      if (data?.type === "workbenchSettingsResult" && data.requestId === requestId) finish(data.error ? new Error(data.error) : undefined, data);
    };
    const abort = () => finish(new DOMException("已取消", "AbortError"));
    const timer = window.setTimeout(() => finish(new Error("读取自定义图片超时，请重试。")), 30000);
    window.addEventListener("message", receive); signal.addEventListener("abort", abort, { once: true });
    if (signal.aborted) abort(); else postHostMessage({ type: "workbenchSettings", requestId, ...action });
  });
}

export async function snapshotCustomImage(name: string, dataUri: string): Promise<CustomImage> {
  const image = new Image();
  await new Promise<void>((resolve, reject) => { image.onload = () => resolve(); image.onerror = () => reject(new Error("图片无法解码，请检查文件格式。")); image.src = dataUri; });
  const width = image.naturalWidth, height = image.naturalHeight;
  if (!width || !height || width > MAX_CUSTOM_IMAGE_SIZE || height > MAX_CUSTOM_IMAGE_SIZE) throw new Error("图片尺寸不能超过 4096×4096。");
  const canvas = document.createElement("canvas"); canvas.width = width; canvas.height = height;
  canvas.getContext("2d")!.drawImage(image, 0, 0);
  const png = canvas.toDataURL("image/png"), bytes = Uint8Array.from(atob(png.split(",")[1]), char => char.charCodeAt(0));
  if (bytes.length > MAX_CUSTOM_IMAGE_BYTES) throw new Error("转换后的图片超过 5 MB，请使用较小的图片。");
  const hash = await crypto.subtle.digest("SHA-256", bytes);
  const id = Array.from(new Uint8Array(hash), n => n.toString(16).padStart(2, "0")).join("");
  return { id, name, dataUri: png, width, height };
}

export function CustomImageLibrary({ query, onSelect, onSettings }: { query: string; onSelect(image: CustomImage): void; onSettings(): void }) {
  const [state, setState] = useState<{ paths: string[]; directory?: string; loading: boolean; error?: string }>({ paths: [], loading: true });
  const [revision, refresh] = useState(0), [busy, setBusy] = useState(false), [selectionError, setSelectionError] = useState("");
  const alive = useRef(true);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  useEffect(() => {
    const controller = new AbortController();
    setState({ paths: [], loading: true }); setSelectionError("");
    void (async () => {
      let directory: string | undefined;
      try {
        directory = (await request({ action: "read" }, controller.signal)).settings.customImageDirectory;
        if (!directory) { setState({ paths: [], loading: false }); return; }
        const result = await request({ action: "listCustomImages" }, controller.signal);
        if (!controller.signal.aborted) setState({ paths: result.images ?? [], directory, loading: false });
      } catch (error) { if (!controller.signal.aborted) setState({ paths: [], directory, loading: false, error: error instanceof Error ? error.message : String(error) }); }
    })();
    return () => controller.abort();
  }, [revision]);
  useEffect(() => {
    const changed = ({ data }: MessageEvent<WorkbenchSettingsResult>) => { if (data?.type === "workbenchSettingsResult" && !data.requestId) refresh(n => n + 1); };
    window.addEventListener("message", changed); return () => window.removeEventListener("message", changed);
  }, []);
  const paths = state.paths.filter(path => path.toLowerCase().includes(query.toLowerCase()));
  const choose = async (path: string, dataUri: string) => {
    if (busy) return;
    setBusy(true); setSelectionError("");
    try { const image = await snapshotCustomImage(path, dataUri); if (alive.current) onSelect(image); }
    catch (error) { if (alive.current) setSelectionError(error instanceof Error ? error.message : String(error)); }
    finally { if (alive.current) setBusy(false); }
  };
  return <>
    <div className="custom-image-source"><span title={state.directory}>{state.directory ?? "尚未设置自定义图片目录"}</span><Button variant="ghost" size="sm" disabled={busy} onClick={onSettings}>设置目录</Button><Button variant="ghost" size="sm" disabled={state.loading || busy} onClick={() => refresh(n => n + 1)}>刷新</Button></div>
    {selectionError ? <p className="custom-image-error" role="alert">{selectionError}</p> : null}
    <div className="builtin-image-grid" aria-busy={state.loading || busy}>
      {paths.map(path => <CustomImageTile key={revision + ":" + path} path={path} disabled={busy} onSelect={dataUri => void choose(path, dataUri)} />)}
      {!paths.length ? <p className="builtin-image-empty" role={state.error ? "alert" : "status"}>{state.loading ? "正在读取自定义图片…" : state.error ?? (!state.directory ? "请在设置中选择自定义图片目录。" : state.paths.length ? "没有匹配的图片" : "目录中没有支持的图片（PNG、JPG、WebP、GIF）。")}</p> : null}
    </div>
  </>;
}

function CustomImageTile({ path, disabled, onSelect }: { path: string; disabled: boolean; onSelect(dataUri: string): void }) {
  const button = useRef<HTMLButtonElement>(null);
  const [visible, setVisible] = useState(false), [source, setSource] = useState(""), [ready, setReady] = useState(false), [error, setError] = useState("");
  useEffect(() => {
    const observer = new IntersectionObserver(entries => { if (entries.some(entry => entry.isIntersecting)) { setVisible(true); observer.disconnect(); } }, { root: button.current!.closest(".builtin-image-grid"), rootMargin: "100px" });
    observer.observe(button.current!); return () => observer.disconnect();
  }, []);
  useEffect(() => {
    if (!visible) return;
    const controller = new AbortController();
    void request({ action: "readCustomImage", path }, controller.signal).then(result => {
      if (!result.image) throw new Error("图片读取结果缺失。");
      setSource(result.image.dataUri);
    }).catch(error => { if (!controller.signal.aborted) setError(error.message); });
    return () => controller.abort();
  }, [visible, path]);
  return <button ref={button} type="button" title={error ? path + " · " + error : path} disabled={disabled || !ready || !!error} aria-label={path} onClick={() => onSelect(source)}>
    <span className="checkerboard">{source && !error ? <img src={source} alt="" onLoad={() => setReady(true)} onError={() => setError("图片无法解码")} /> : <small>{error ? "读取失败" : "加载中…"}</small>}</span><small>{path}</small>
  </button>;
}

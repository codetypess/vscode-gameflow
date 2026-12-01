import { DialogHeading } from "../components/dialog-heading";
import { useEffect, useMemo, useRef, useState } from "react";
import { Box, FolderOpen } from "lucide-react";
import { composeCanvasPage } from "../../shared/canvas-instances";
import type { GameFlowDocument, GameFlowPage } from "../../shared/model";
import type { CanvasSources } from "../../shared/canvas-references";
import type { PsdAsset } from "../../shared/psd-meta";
import { previewPage } from "../../shared/prototype-frame";
import { pageRootType } from "../../shared/ui-components";
import type { DesignSize } from "../../shared/workbench-settings";
import { useSliceResources } from "../runtime/resource-context";
import { postHostMessage, isBrowserPreview } from "../vscode-api";
import { Button } from "../components/ui/button";
import { CanvasPageSurface } from "./canvas-page-surface";
import { syncDialogResizeEdges, useSyncDialogSize } from "./use-sync-dialog-size";

export function CanvasReferencePicker({ document, sources, source, designSize, pageAssets, currentPageId, cellsOnly = false, replacedChildren = 0, onSource, onPick, onClear, onClose }: {
  document: GameFlowDocument; sources: CanvasSources; source: string; currentPageId?: string; cellsOnly?: boolean; replacedChildren?: number;
  designSize: DesignSize; pageAssets: Record<string, PsdAsset>;
  onSource: (source: string) => void; onPick: (source: string, id: string) => void; onClear?: () => void; onClose: () => void;
}) {
  const { size, resizeEdgeProps } = useSyncDialogSize({ storageKey: "gameflow.canvasReferencePicker.size.v1", defaultWidth: 960, defaultHeight: 680, minWidth: 360, minHeight: 300, viewportMargin: 32 });
  const [search, setSearch] = useState({ source, query: "" });
  const [selection, setSelection] = useState<{ source: string; id: string }>();
  const focus = useRef<HTMLInputElement>(null);
  useEffect(() => {
    const trigger = window.document.activeElement;
    focus.current?.focus();
    return () => { if (trigger instanceof HTMLElement && trigger.isConnected) trigger.focus(); };
  }, []);
  const entry = sources[source];
  const local = !source || entry?.currentFile;
  const sourceDocument = local ? document : entry?.document;
  const title = cellsOnly ? "选择渲染项" : "引用画布组件";
  const pages = sourceDocument?.pages.filter(page => !cellsOnly || pageRootType(page) === "UIBox") ?? [];
  const query = search.source === source ? search.query : "";
  const visible = pages.filter(page => page.name.toLowerCase().includes(query.trim().toLowerCase()));
  const isCurrentPage = (page: GameFlowPage) => !!local && page.id === currentPageId;
  const selected = (selection?.source === source ? visible.find(page => page.id === selection.id && !isCurrentPage(page)) : undefined)
    ?? visible.find(page => !isCurrentPage(page));
  const preview = useMemo(() => {
    if (!selected) return undefined;
    const composition = composeCanvasPage(document, selected, sources, local ? "" : source);
    return { page: previewPage(composition.page, designSize), errors: composition.errors };
  }, [designSize, document, local, selected, source, sources]);

  return <div className="canvas-reference-backdrop" onPointerDown={event => { event.stopPropagation(); if (event.target === event.currentTarget) onClose(); }}>
    <section role="dialog" aria-modal="true" aria-label={title} className="floating-panel workbench-dialog canvas-reference-picker" style={size} onKeyDown={event => {
      event.stopPropagation();
      if (event.key === "Escape") onClose();
      if (event.key === "Tab") {
        const items = Array.from(event.currentTarget.querySelectorAll<HTMLElement>("button:not(:disabled), input, select"));
        const first = items[0], last = items.at(-1);
        if (event.shiftKey && event.target === first) { event.preventDefault(); last?.focus(); }
        else if (!event.shiftKey && event.target === last) { event.preventDefault(); first?.focus(); }
      }
    }}>
      <DialogHeading heading={title} closeLabel="关闭画布引用选择" onClose={onClose} />
      <div className="canvas-reference-picker-body">
        <div className="canvas-reference-sidebar">
          <label className="property-field"><span>来源</span>
            <select className="canvas-reference-source" aria-label="画布引用来源" title={source || "当前文件"} value={source} onChange={event => onSource(event.target.value)}>
              <option value="">当前文件</option>
              {Object.keys(sources).map(key => <option value={key} key={key}>{key}</option>)}
            </select>
          </label>
          <Button variant="outline" size="sm" onClick={() => postHostMessage({ type: "chooseCanvasSource" })}><FolderOpen size={14} />引用其他画布…</Button>
          {isBrowserPreview && !local && <p className="property-hint">正在使用导入快照。更新源文件后，请重新导入。</p>}
          <input ref={focus} aria-label="搜索画布组件" placeholder="搜索画布名称" value={query} onChange={event => setSearch({ source, query: event.target.value })} />
          {entry?.error && <p className="layout-diagnostics" role="status">{entry.error}</p>}
          <div className="canvas-reference-options" role="group" aria-label="可引用的画布">
            {visible.map(page => <button key={page.id} type="button" aria-pressed={page.id === selected?.id} disabled={isCurrentPage(page)} onClick={() => setSelection({ source, id: page.id })}>
              <Box size={16} aria-hidden="true" /><span>{page.name}<small>{pageRootType(page)} · {page.id}{isCurrentPage(page) ? " · 当前画布" : ""}</small></span>
            </button>)}
            {!visible.length && !entry?.error && <p className="property-hint" role="status">{query.trim() ? "没有匹配的画布。" : "没有可引用的画布。"}</p>}
          </div>
        </div>
        {preview && <CanvasReferencePreview page={preview.page} errors={preview.errors} asset={local ? pageAssets[preview.page.id] : undefined} />}
        {!preview && <div className="canvas-reference-preview-empty">选择画布后预览</div>}
      </div>
      <footer>
        {replacedChildren > 0 && <span className="property-hint">确认后会替换列表中现有的 {replacedChildren} 个子节点，可撤销。</span>}
        {onClear && <Button variant="ghost" size="sm" onClick={onClear}>清除绑定</Button>}
        <Button variant="outline" size="sm" onClick={onClose}>取消</Button>
        <Button size="sm" disabled={!selected} onClick={() => { if (selected) onPick(local ? "" : source, selected.id); }}>{cellsOnly ? "使用此渲染项" : "引用组件"}</Button>
      </footer>
      {syncDialogResizeEdges.map(edge => <span key={edge} className="sync-resize-edge" data-edge={edge} aria-hidden="true" {...resizeEdgeProps(edge)} />)}
    </section>
  </div>;
}

function CanvasReferencePreview({ page, asset, errors }: { page: GameFlowPage; asset?: PsdAsset; errors: ReadonlyMap<string, string> }) {
  const stage = useRef<HTMLDivElement>(null);
  const [available, setAvailable] = useState({ width: 0, height: 0 });
  const resources = useSliceResources();
  useEffect(() => {
    const observer = new ResizeObserver(([entry]) => {
      const { width, height } = entry.contentRect;
      setAvailable({ width, height });
    });
    if (stage.current) observer.observe(stage.current);
    return () => observer.disconnect();
  }, []);
  const { width, height } = page.frame;
  const scale = Math.min(2, available.width / width, available.height / height);
  return <section className="canvas-reference-preview" aria-label="画布预览">
    <header><strong title={page.name}>{page.name}</strong><small>{Math.round(width)} × {Math.round(height)}</small></header>
    <div ref={stage} className="canvas-reference-preview-stage">
      {scale > 0 && <div className="canvas-reference-preview-frame" style={{ width: width * scale, height: height * scale }}>
        <div className="canvas-reference-preview-surface" style={{ width, height, transform: `scale(${scale})` }}>
          <CanvasPageSurface page={page} resources={resources} mode={resources.mode ?? "prototype"} source={asset} errors={errors} scopeId={null} outlines={false} />
        </div>
      </div>}
    </div>
  </section>;
}

import * as Menu from "@radix-ui/react-dropdown-menu";
import { ChevronRight, FileDiff } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { isImageData } from "../../shared/model";
import { compareCanvasVersions } from "../../shared/page-version-changes";
import { fieldNames, type Change, type SyncNode } from "../../shared/page-sync";
import { prefabPropertyNames } from "../../shared/prefab-sync-properties";
import type { CanvasVersionControl, CanvasVersionPages, HostToWebviewMessage } from "../../shared/protocol";
import { COMPONENTS } from "../../shared/ui-components";
import { DialogHeading } from "../components/dialog-heading";
import { Button } from "../components/ui/button";
import { postHostMessage } from "../vscode-api";
import { SyncPreview } from "./page-sync-dialog";
import { changeValue } from "./sync-change";
import { SyncTree } from "./sync-tree";
import { syncDialogResizeEdges, useSyncDialogSize } from "./use-sync-dialog-size";

const baselineLabels: Record<CanvasVersionControl, string> = { git: "Git HEAD", svn: "SVN BASE" };

interface ReviewRequest {
  requestId: string;
  repository: CanvasVersionControl;
  nodeId?: string;
  result?: CanvasVersionPages | { error: string };
}

export function usePageVersionChanges() {
  const [repositories, setRepositories] = useState<CanvasVersionControl[]>([]);
  const [review, setReview] = useState<ReviewRequest>();
  useEffect(() => {
    const receive = ({ data }: MessageEvent<HostToWebviewMessage>) => {
      if (data?.type === "canvasVersionControls") setRepositories(data.repositories);
      if (data?.type === "pageVersionChangesResult") {
        setReview(current => current?.requestId === data.requestId ? { ...current, result: data } : current);
      }
    };
    window.addEventListener("message", receive);
    return () => window.removeEventListener("message", receive);
  }, []);

  function open(repository: CanvasVersionControl, pageId: string, nodeId?: string) {
    const requestId = crypto.randomUUID();
    setReview({ requestId, repository, nodeId });
    postHostMessage({ type: "pageVersionChanges", requestId, pageId, repository });
  }
  return { repositories, review, open, close: () => setReview(undefined) };
}

export function PageVersionChangesItem({ repositories, disabled, onSelect }: {
  repositories: CanvasVersionControl[];
  disabled: boolean;
  onSelect: (repository: CanvasVersionControl) => void;
}) {
  if (!repositories.length) return null;
  if (repositories.length === 1) return <Menu.Item disabled={disabled} onSelect={() => onSelect(repositories[0])}>
    <FileDiff size={14} /><span>查看修改</span>
  </Menu.Item>;
  return <Menu.Sub>
    <Menu.SubTrigger disabled={disabled}><FileDiff size={14} /><span>查看修改</span><ChevronRight size={14} /></Menu.SubTrigger>
    <Menu.Portal><Menu.SubContent loop sideOffset={2} collisionPadding={6} className="layer-context-menu layer-context-submenu" aria-label="修改基准"
      onContextMenu={event => event.preventDefault()} onPointerDown={event => event.stopPropagation()} onKeyDown={event => event.stopPropagation()}>
      {repositories.map(repository => <Menu.Item key={repository} onSelect={() => onSelect(repository)}>{baselineLabels[repository]}</Menu.Item>)}
    </Menu.SubContent></Menu.Portal>
  </Menu.Sub>;
}

const propertyLabels: Record<string, string> = {
  type: "控件类型", rootType: "页面类型", kind: "页面形式", exportName: "导出名称",
  background: "背景颜色", "artPsd.source": "绑定 PSD", "artPsd.documentId": "PSD 文档标识",
  prefabTarget: "绑定预制体", componentRootId: "组件根节点", imageData: "内嵌图片",
  "prototype.x": "画板横坐标", "prototype.y": "画板纵坐标",
  "prototype.designSize.width": "设计宽度", "prototype.designSize.height": "设计高度",
};

function ReviewValue({ tree, change, name }: { tree: SyncNode[]; change: Change; name: string }) {
  const property = change.property;
  const node = tree.find(item => item.id === change.id);
  const value = property ? node?.properties?.[property] : undefined;
  if (typeof value === "string" && isImageData(value)) return <img className="version-change-image" src={value} alt="内嵌图片" />;
  if (value === null) return "无";
  if (node && property === "type") return COMPONENTS[node.type].laya;
  if (value && typeof value === "object") {
    return JSON.stringify(value, (_key, item) => typeof item === "string" && isImageData(item) ? "内嵌图片" : item);
  }
  return changeValue(tree, change, node?.root ? undefined : name);
}

function VersionComparison({ pages, baseline, nodeId }: { pages: CanvasVersionPages; baseline: string; nodeId?: string }) {
  const { before, after } = pages;
  const review = useMemo(() => compareCanvasVersions(pages), [pages]);
  const { nodes, changes, old, current } = review;
  const [selected, setSelected] = useState(nodeId && nodes.has(nodeId) ? nodeId : changes[0]?.id ?? after.id);
  const [expanded, setExpanded] = useState(() => {
    const open = new Set([""]);
    for (const id of [selected, ...changes.map(change => change.id)]) {
      for (let parent = nodes.get(id)?.parent; parent && !open.has(parent); parent = nodes.get(parent)?.parent) open.add(parent);
    }
    return open;
  });
  const toggle = (id: string) => setExpanded(previous => {
    const next = new Set(previous);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    return next;
  });
  const selectPreview = (id: string) => {
    const parents = [""];
    for (let parent = nodes.get(id)?.parent; parent; parent = nodes.get(parent)?.parent) parents.push(parent);
    setExpanded(previous => new Set([...previous, ...parents]));
    setSelected(id);
  };
  const fitSize = {
    width: Math.max(after.frame.width, before?.frame.width ?? 0),
    height: Math.max(after.frame.height, before?.frame.height ?? 0),
  };
  const details = changes.filter(change => change.id === selected);
  return <div className="sync-layout">
    <SyncTree page={after} nodes={nodes.values()} changes={changes} selected={selected} expanded={expanded} onToggle={toggle} onSelect={setSelected} />
    <section className="sync-main">
      <div className="sync-bar"><strong>{nodes.get(selected)?.name ?? after.name}</strong></div>
      <div className="sync-boards">
        <figure><figcaption>修改前 · {baseline}</figcaption>
          {before ? <SyncPreview page={before} nodes={old} old={[]} changes={changes} selected={selected} fitSize={fitSize} onSelect={selectPreview} />
            : <div className="sync-preview checkerboard"><span>基准版本中没有此画板</span></div>}
        </figure>
        <figure><figcaption>修改后 · 当前画板</figcaption>
          <SyncPreview page={after} nodes={current} old={old} changes={changes} selected={selected} fitSize={fitSize} onSelect={selectPreview} />
        </figure>
      </div>
    </section>
    <aside className="sync-detail" aria-label="修改详情">
      {!changes.length ? <p>画板与基准版本一致。</p> : !details.length ? <p>该节点没有修改。</p> : null}
      {details.map(change => <fieldset key={change.key}>
        <legend>{change.property ? propertyLabels[change.property] ?? prefabPropertyNames[change.property] ?? change.property : fieldNames[change.field]}</legend>
        <dl className="sync-values">
          <dt>修改前</dt><dd><ReviewValue tree={old} change={change} name={before?.name ?? after.name} /></dd>
          <dt>修改后</dt><dd><ReviewValue tree={current} change={change} name={after.name} /></dd>
        </dl>
      </fieldset>)}
    </aside>
  </div>;
}

export function PageVersionChangesDialog({ review, close }: { review: ReviewRequest; close: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  const { size, resizeEdgeProps } = useSyncDialogSize({
    storageKey: "gameflow.pageVersionChanges.size", defaultWidth: 1280, defaultHeight: 760, minWidth: 360, minHeight: 300,
  });
  useEffect(() => {
    const dialog = ref.current!;
    dialog.showModal();
    return () => dialog.close();
  }, []);
  const baseline = baselineLabels[review.repository];
  const { result } = review;
  return <dialog ref={ref} className="floating-panel workbench-dialog page-sync-dialog page-version-dialog" aria-label="查看修改"
    style={{ width: size.width, height: size.height }} onCancel={event => { event.preventDefault(); close(); }}>
    <DialogHeading heading="查看修改" onClose={close}>
      <span>{result && "after" in result ? result.after.name + " / " : ""}{baseline}</span>
    </DialogHeading>
    {result ? "error" in result ? <div className="sync-detail" role="alert">无法读取版本差异。{result.error}</div>
      : <VersionComparison pages={result} baseline={baseline} nodeId={review.nodeId} />
      : <div className="sync-detail" role="status">正在读取{baseline}版本…</div>}
    <footer><Button variant="outline" onClick={close}>关闭</Button></footer>
    {syncDialogResizeEdges.map(edge => <span key={edge} className="sync-resize-edge" data-edge={edge} aria-hidden="true" {...resizeEdgeProps(edge)} />)}
  </dialog>;
}

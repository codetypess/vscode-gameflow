import { ImageSlotField } from "./image-slot-field";
import { allocateElementId } from "../../shared/element-id";
import { useState, type CSSProperties, type ReactNode } from "react";
import { ChevronDown, ChevronUp, ImagePlus, LockKeyhole, X } from "lucide-react";
import type { Frame, GameFlowNode, GameFlowPage, NodeStyle, PageRootType } from "../../shared/model";
import { addBackgroundImage, defaultStyle, inheritedFlag, NODE_LABELS } from "../../shared/editor-ops";
import { Button } from "../components/ui/button";
import { Input } from "../components/ui/input";
import { ScrollArea } from "../components/ui/scroll-area";
import { Separator } from "../components/ui/separator";
import { Field, ColorField, NumericPropertyRow, SliderPropertyRow } from "./fields";
import { VariableField } from "./variable-field";
import { LabelProperties, LayoutProperties, PageLayoutProperties, WidgetProperties } from "./ui-properties";
import { isListContent, COMPONENTS, flowType, PAGE_ROOTS, PAGE_ROOT_TYPES, pageRootType } from "../../shared/ui-components";
import { AXES, resolvePageLayout, constraintsFor, managedAxis } from "../../shared/ui-layout";
import { configurePrototype, pageInPrototype, prototypeFrame } from "../../shared/prototype-frame";
import type { DesignSize } from "../../shared/workbench-settings";
import { editNodeFrame, setImageUseSourceSize, setNodeAnchor } from "../../shared/ui-edit";
import { hasNodeSkin, sliderOwner } from "../../shared/ui-parts";
import { ControlPartsProperties } from "./control-parts";
import type { ColorPreview } from "../lib/color-edit";
import { CanvasPropertyProvider, type OverrideActions } from "./override-properties";
import type { CanvasNodeInfo } from "../../shared/canvas-instances";
import { TextControls } from "./text-controls";
import { ReferenceBar } from "./reference-bar";
import type { CanvasOverrideManager } from "./override-panel";
import { useSliceResources } from "../runtime/resource-context";
import { isBrowserPreview, postHostMessage } from "../vscode-api";

function PageBindings({ page, hasPrefabDirectory }: { page: GameFlowPage; hasPrefabDirectory: boolean }) {
  const bindings = [
    { kind: "psd", label: "PSD", path: page.artPsd?.source },
    { kind: "prefab", label: "预制体", path: page.prefabSync?.target }
  ] as const;
  return <details className="property-details" open>
    <summary>绑定关系</summary>
    {bindings.map(({ kind, label, path }) => {
      const action = `在文件资源管理器中显示${label}文件`;
      const unavailable = !path ? `尚未绑定${label}` : isBrowserPreview ? "仅 VS Code 支持定位文件" :
        kind === "prefab" && !hasPrefabDirectory ? "请先设置预制体导出根目录" : undefined;
      return <div className="binding-path-row" key={kind} title={unavailable}>
        <label className="property-field">
          <span>{label}</span>
          <Input readOnly value={path ?? ""} title={path} placeholder="—" />
        </label>
        <Button type="button" variant="ghost" size="icon" aria-label={action} title={unavailable ?? action} disabled={!!unavailable}
          onClick={() => { if (path) postHostMessage({ type: "revealPageBinding", pageId: page.id, kind, expectedPath: path }); }}>
          <svg aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill="currentColor">
            <path d="M19 19H5V5h7V3H5c-1.11 0-2 .9-2 2v14c0 1.1.89 2 2 2h14c1.1 0 2-.9 2-2v-7h-2v7zM14 3v2h3.59l-9.83 9.83 1.41 1.41L19 6.41V10h2V3h-7z" />
          </svg>
        </Button>
      </div>;
    })}
  </details>;
}

function PrototypeProperties({ page, frame, designSize, onPage }: {
  page: GameFlowPage; frame: Frame; designSize: DesignSize; onPage: (transform: (page: GameFlowPage) => GameFlowPage) => void;
}) {
  const custom = page.prototype?.designSize !== undefined;
  return <details className="property-details" open>
    <summary>原型属性</summary>
    <NumericPropertyRow label="画布位置" integer fields={(["x", "y"] as const).map(axis => ({
      axis: axis.toUpperCase(), ariaLabel: `原型 ${axis.toUpperCase()}`, value: frame[axis],
      onCommit: value => onPage(item => configurePrototype(item, prototypeFrame(item, designSize)!, { [axis]: value }))
    }))} />
    <label className="property-field compact-property-field"><span>尺寸来源</span>
      <select aria-label="设计尺寸来源" value={custom ? "custom" : "inherit"} onChange={event => {
        const useCustom = event.target.value === "custom";
        onPage(item => {
          const origin = prototypeFrame(item, designSize)!;
          return configurePrototype(item, origin, { designSize: useCustom ? { width: origin.width, height: origin.height } : undefined });
        });
      }}>
        <option value="inherit">继承默认</option>
        <option value="custom">自定义</option>
      </select>
    </label>
    <NumericPropertyRow label="设计尺寸" integer fields={(["width", "height"] as const).map(key => ({
      axis: key === "width" ? "W" : "H", ariaLabel: key === "width" ? "设计宽度" : "设计高度", value: frame[key],
      readOnly: !custom, min: 1, max: Number.MAX_SAFE_INTEGER,
      onCommit: value => onPage(item => {
        const origin = prototypeFrame(item, designSize)!;
        return configurePrototype(item, origin, { designSize: { width: origin.width, height: origin.height, [key]: value } });
      })
    }))} />
  </details>;
}

export function Inspector({ makeId, page, authoredPage, designSize, variablePage = page, node, selectedNodes = [], editingPage, hasPrefabDirectory, onNode, onPage, onColorPreview, onClose, onEnter, onImport, onCreateParts, panelRef, panelStyle, resizeHandles, referenceError, referenceName, overrideManager, onOpenSource, onOpenCell, referenceMeta, overrideActions }: {
  makeId?: () => string;
  variablePage?: GameFlowPage;
  page: GameFlowPage; node: GameFlowNode | null; editingPage: boolean;
  authoredPage: GameFlowPage; designSize: DesignSize;
  hasPrefabDirectory: boolean;
  selectedNodes?: GameFlowNode[];
  panelRef?: (element: HTMLElement | null) => void; panelStyle?: CSSProperties; resizeHandles?: ReactNode;
  onNode: (id: string, patch: Partial<GameFlowNode>) => void;
  onPage: (transform: (page: GameFlowPage) => GameFlowPage) => void;
  onColorPreview: (preview: ColorPreview | null) => void;
  onClose: () => void; onEnter: () => void; onImport: () => void;
  onCreateParts: () => void;
  referenceError?: string; onOpenSource: () => void; onOpenCell: () => void;
  referenceName?: string; overrideManager?: CanvasOverrideManager;
  referenceMeta?: CanvasNodeInfo; overrideActions?: OverrideActions;
}) {
  const [collapsed, setCollapsed] = useState(false);
  const locked = node ? inheritedFlag(page, node, "locked") : false;
  const resources = useSliceResources();
  const geometry = resolvePageLayout(page, resources.sizes);
  const outer = node ? undefined : prototypeFrame(authoredPage, designSize);
  const frame = node ? geometry.nodes.get(node.id)!.local : outer ? pageInPrototype(authoredPage, outer) : authoredPage.frame;
  const parent = page.nodes.find((n) => n.id === node?.parentId);
  const sampleContent = !!node && isListContent(page, node);
  const identityLabel = node ? `${NODE_LABELS[node.type]}(${COMPONENTS[node.type].laya})` : `${page.kind === "modal" ? "弹窗" : "页面"}(${pageRootType(page)})`;
  const appearance = { ...defaultStyle(node?.type ?? "rectangle"), ...node?.style };
  const setFrame = (key: keyof Frame, value: string) => {
    if (node) onPage((item) => editNodeFrame(item, node.id, { ...frame, [key]: Number(value) }, "resize", resources.sizes));
    else onPage(item => {
      const origin = prototypeFrame(item, designSize);
      const positioned = origin ? configurePrototype(item, origin, {}) : item;
      return { ...positioned, frame: { ...positioned.frame, [key]: Number(value) } };
    });
  };
  const setStyle = (patch: Partial<NodeStyle>) => { if (node) onNode(node.id, { style: { ...node.style, ...patch } }); };
  const previewColor = (property: ColorPreview["property"], value: string | null) => onColorPreview(value === null ? null : { pageId: page.id, nodeId: node?.id, property, value });
  return <CanvasPropertyProvider actions={overrideActions}><aside ref={panelRef} className="inspector floating-panel" aria-label="悬浮属性面板" style={panelStyle} onContextMenu={event=>{event.preventDefault();event.stopPropagation();}} onPointerDown={(event) => event.stopPropagation()}>
    <div className="floating-heading">
      <strong>{selectedNodes.length > 1 ? `已选择 ${selectedNodes.length} 个控件` : node ? "控件属性" : "页面属性"}</strong>
      <Button variant="ghost" size="icon" aria-label={collapsed ? "展开属性面板" : "收起属性面板"} onClick={() => setCollapsed(!collapsed)}>{collapsed ? <ChevronDown size={14} /> : <ChevronUp size={14} />}</Button>
      <Button variant="ghost" size="icon" aria-label="关闭属性面板" onClick={onClose}><X size={14} /></Button>
    </div>
    {!collapsed ? <ScrollArea className="inspector-scroll" label="属性内容" key={selectedNodes.length > 1 ? "selection" : node?.id ?? page.id}>
    {selectedNodes.length > 1 ? <div className="inspector-content multiselection-summary">
      <p className="property-hint">Ctrl 点击增减选择 · Shift 点击连续选择</p>
      <ul>{selectedNodes.map(item => <li key={item.id}><span>{item.name}</span><small>{COMPONENTS[item.type].laya}</small></li>)}</ul>
      <p className="property-hint">方向键移动整组 · Delete / Backspace 删除<br />单击控件可编辑它的属性</p>
    </div> : <div className="inspector-content">
      {outer && !editingPage && <>
        <PrototypeProperties page={authoredPage} frame={outer} designSize={designSize} onPage={onPage} />
        <Separator />
      </>}
      <div className="component-identity"><span title={identityLabel}>{identityLabel}</span><code title="稳定节点 ID">{referenceMeta?.target.path.at(-1)?.nodeId ?? node?.id ?? page.id}</code></div>
      {referenceMeta?.ownerId ? <ReferenceBar key={node?.id} meta={referenceMeta} name={referenceName} error={referenceError} manager={overrideManager} onOpenSource={onOpenSource} /> : null}
      {geometry.issues.length ? <div className="layout-diagnostics" role="status"><strong>布局需要调整</strong>{geometry.issues.slice(0, 4).map((issue, i) => <p key={i}>{issue.message}</p>)}<p>暂用原始位置/尺寸显示，可继续修改。</p></div> : null}
      {!node ? <label className="property-field"><span>页面类型</span><select aria-label="页面类型" value={pageRootType(page)} onChange={event => {
        const rootType = event.target.value as PageRootType;
        onPage(item => {
          const origin = prototypeFrame(item, designSize);
          if (rootType !== "UIBox" || !origin) return { ...item, rootType };
          const local = pageInPrototype(item, origin);
          return { ...item, rootType, prototype: undefined, frame: { ...item.frame, x: origin.x + local.x, y: origin.y + local.y } };
        });
      }}>
        {PAGE_ROOT_TYPES.map((type) => <option key={type} value={type}>{PAGE_ROOTS[type].label} ({type})</option>)}
      </select></label> : null}
      <Field label={node ? "名称" : "页面名称"} value={node?.name ?? page.name} disabled={locked} validate={(name) => !!name.trim()} onCommit={(name) => {
        if (!name.trim()) return;
        if (node) onNode(node.id, { name: name.trim() }); else onPage((item) => ({ ...item, name: name.trim() }));
      }} />
      {node ? <>
        <VariableField page={variablePage} node={node} disabled={locked} onCommit={(variableName) => onNode(node.id, { variableName })} />
        <label className="property-toggle" title={node.id === page.componentRootId ? "组件根始终导出" :
          referenceMeta?.inherited ? "在源组件中设置导出" : "导出此控件及其子节点到预制体"}>
          <span>导出节点</span>
          <input type="checkbox" checked={!sampleContent && (node.exportEnabled !== false || node.id === page.componentRootId)}
            disabled={locked || sampleContent || referenceMeta?.inherited || node.id === page.componentRootId}
            onChange={event => onNode(node.id, { exportEnabled: event.target.checked ? undefined : false })} />
        </label>
      </> :
        <Field label="导出名称" value={page.exportName ?? ""} onCommit={value => onPage(item => ({ ...item, exportName: value.trim() || undefined }))} />}
      <div className="property-section-title">基础属性</div>
      <NumericPropertyRow label={outer ? "相对位置" : "位置"} integer disabled={locked} fields={(["x", "y"] as const).map(key => ({ axis: key.toUpperCase(), ariaLabel: key.toUpperCase(), value: !node && !outer && editingPage ? 0 : frame[key],
        readOnly: !node && (outer ? constraintsFor(key).some(k => page.layout?.[k] != null) : editingPage), disabled: !!node && (!!sliderOwner(page, node) || managedAxis(parent, key) || (flowType(parent) !== "free" && node.layout?.crossAxisMode !== "explicit" && !constraintsFor(key).some(k => node.layout?.[k] != null))), onCommit: value => setFrame(key, String(value)) }))} />
      <NumericPropertyRow label={outer ? "页面尺寸" : "尺寸"} integer disabled={locked || !!parent?.cellPrefab} fields={(["x", "y"] as const).map(axis => {
        const { size, leading, trailing } = AXES[axis];
        const label = axis === "x" ? "W" : "H";
        return { axis: label, ariaLabel: label, value: frame[size], min: 8,
          readOnly: !!outer && page.layout?.[leading] != null && page.layout[trailing] != null, onCommit: value => setFrame(size, String(value)) };
      })} />
      {node ? <>
        {([{ label: "锚点", keys: ["anchorX", "anchorY"], initial: 0 }, { label: "缩放", keys: ["scaleX", "scaleY"], initial: 1 }, { label: "倾斜", keys: ["skewX", "skewY"], initial: 0 }, { label: "旋转", keys: ["rotation"], initial: 0 }] as const).map(row => <NumericPropertyRow key={row.label} label={row.label} precision={2} disabled={locked} fields={row.keys.map((key, i) => ({ axis: key === "rotation" ? "°" : i ? "Y" : "X", ariaLabel: key === "rotation" ? "旋转角度" : `${row.label} ${i ? "Y" : "X"}`, value: node.transform?.[key] ?? row.initial, ...(row.label === "锚点" ? { min: 0, max: 1 } : {}), onCommit: value => key === "anchorX" || key === "anchorY" ? onPage(item => setNodeAnchor(item, node.id, { [key]: value }, resources.sizes)) : onNode(node.id, { transform: { ...node.transform, [key]: value } }) }))} />)}
        <SliderPropertyRow label="不透明度" value={appearance.opacity} disabled={locked} onCommit={opacity => setStyle({ opacity })} />
        {!geometry.nodes.get(node.id)!.inverse ? <p className="property-hint">变换使控件压扁，画布拖动暂不可用；调整缩放或倾斜可恢复。</p> : null}
        {locked ? <div className="locked-message"><LockKeyhole size={13} />控件已锁定，请在图层树中解锁</div> : null}
        <LayoutProperties page={page} node={node} locked={locked} structureProtected={!!referenceMeta?.inherited || !!referenceMeta?.reference} onNode={onNode} onPage={onPage} onOpenCell={onOpenCell} />
        {!node.prefab ? <><ControlPartsProperties page={page} node={node} locked={locked} onNode={onNode} onPage={onPage} onCreateParts={onCreateParts} />
        <WidgetProperties node={node} locked={locked} onNode={onNode}
          onImageColorPreview={value => previewColor("imageColor", value)}
          onUseSourceSize={enabled => onPage(item => setImageUseSourceSize(item, node.id, enabled, resources.sizes))} /></> : null}
        {(["text", "input"].includes(node.type)) ? <>
          <div className="property-section-title">文字</div>
          <Field label="文字内容" multiline={node.type === "text"} value={node.text ?? node.name} disabled={locked} onCommit={(text) => onNode(node.id, { text })} />
          <Field label="字号" type="number" min={1} max={300} value={appearance.fontSize} disabled={locked} onCommit={(fontSize) => setStyle({ fontSize: Number(fontSize) })} />
          <ColorField label="文字颜色" value={appearance.color} disabled={locked} onPreview={value => previewColor("color", value)} onCommit={(color) => setStyle({ color })} />
          <TextControls style={appearance} valign={node.widget?.valign ?? (node.type === "text" ? "top" : "middle")} disabled={locked} onStyle={setStyle} onVertical={valign => onNode(node.id, { widget: { ...node.widget, valign } })} />
          <LabelProperties node={node} locked={locked} onNode={onNode} />
        </> : null}
        {node.type === "image" ? <ImageSlotField node={node} hasPsd={!!page.artPsd} field="image" label="图片" disabled={locked} onChange={image => onNode(node.id, { image, imageData: undefined })} /> : null}
        {node.type === "button" ? <><ImageSlotField node={node} hasPsd={!!page.artPsd} field="normalSkin" label="普通图片" disabled={locked} onChange={normalSkin => onNode(node.id, { normalSkin })} /><ImageSlotField node={node} hasPsd={!!page.artPsd} field="selectedSkin" label="选中图片" disabled={locked} onChange={selectedSkin => onNode(node.id, { selectedSkin })} /><ImageSlotField node={node} hasPsd={!!page.artPsd} field="disabledSkin" label="禁用图片" disabled={locked} onChange={disabledSkin => onNode(node.id, { disabledSkin })} />{!node.normalSkin ? <p className="property-hint">普通图片为空，按钮保留点击区域。</p> : null}</> : null}
        {!node.prefab && COMPONENTS[node.type].children && node.type !== "button" && flowType(node) === "free" ? <><div className="property-section-title">外观</div><Button variant="outline" size="sm" disabled={locked} onClick={() => onPage(item => {
          const reserved = new Set(item.nodes.map(child => child.id)); return addBackgroundImage(item, node.id, makeId ?? (() => allocateElementId(reserved)));
        })}><ImagePlus size={14} />添加背景图片</Button></> : null}

      </> : <>
        <ColorField label="页面背景" value={page.background ?? "#ffffff"} onPreview={value => previewColor("background", value)} onCommit={(background) => onPage((item) => ({ ...item, background }))} />
        <PageLayoutProperties page={page} onPage={onPage} />
        <PageBindings page={page} hasPrefabDirectory={hasPrefabDirectory} />
        <Button size="sm" variant="outline" onClick={onEnter}>进入页面编辑</Button>
      </>}
    </div>}
    </ScrollArea> : null}
    {resizeHandles}
  </aside></CanvasPropertyProvider>;
}

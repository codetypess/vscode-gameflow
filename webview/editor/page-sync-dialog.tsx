import { SyncTree, changeSymbols } from "./sync-tree";
import { Button } from "../components/ui/button";
import { DialogHeading } from "../components/dialog-heading";
import { useEffect, useMemo, useRef, useState } from "react";
import type { Frame, GameFlowDocument, GameFlowPage } from "../../shared/model";
import { coordinatedBase, fieldNames, type Change, type Decision, type PsdComponentInstance, type Side, type SyncNode } from "../../shared/page-sync";
import { draftStamp } from "../../shared/psd-draft";
import type { PsdAsset } from "../../shared/psd-meta";
import { requestPsd, sourceBytes } from "../runtime/page-psd";
import { isBrowserPreview } from "../vscode-api";
import { NodeView, orderedNodes } from "./node-view";
import { resolvePageLayout } from "../../shared/ui-layout";
import { SliceResourcesProvider, useSliceResources } from "../runtime/resource-context";
import { syncDialogResizeEdges, useSyncDialogSize } from "./use-sync-dialog-size";
import { SyncChange, describeDecision } from "./sync-change";
import { PsdSyncLayerPicker } from "./psd-sync-layer-picker";
import { loadComponentPsds, type ComponentPsdTarget } from "../runtime/component-psd";
import { sliceLayers } from "../../shared/psd-meta";
import type { CanvasSources } from "../../shared/canvas-references";
import { comparePsdSession, planPsdSync, verifyPsdSyncCopy } from "../runtime/psd-sync-plan";
import type { ResourceMode } from "../../shared/image-slots";
import { bindPrototypePsd } from "../../shared/psd-prototype";
import { useRuntimeResources } from "../runtime/resources";
import { CanvasPageSurface } from "./canvas-page-surface";
import { useSyncTreeWidth } from "./use-sync-tree-width";
import "./page-sync.css";

async function reviewStamp(asset:PsdAsset) {
  const digest=await crypto.subtle.digest("SHA-256",new TextEncoder().encode(draftStamp(asset)));
  return Array.from(new Uint8Array(digest),byte=>byte.toString(16).padStart(2,"0")).join("");
}

export function syncPreviewHitNode(nodes:SyncNode[],old:SyncNode[],x:number,y:number) {
  const current=new Set(nodes.map(node=>node.id));
  const candidates=[...nodes.filter(node=>node.root),...old.filter(node=>!node.root && !current.has(node.id)),...nodes.filter(node=>!node.root)];
  for(let index=candidates.length-1;index>=0;index--) {
    const node=candidates[index], frame=node.frame;
    if(x>=frame.x && x<=frame.x+frame.width && y>=frame.y && y<=frame.y+frame.height) return node.id;
  }
}

interface SyncPreviewProps {page:GameFlowPage;asset?:PsdAsset;source?:PsdAsset;nodes:SyncNode[];selected:string;changes:Change[];old:SyncNode[];resourceMode?:ResourceMode;canvasSize?:Pick<Frame,"width"|"height">;fitSize?:Pick<Frame,"width"|"height">;onSelect?:(id:string)=>void}
export function SyncPreview({page,asset,source,nodes,selected,changes,old,resourceMode="prototype",canvasSize,fitSize,onSelect}:SyncPreviewProps) {
  const ref=useRef<HTMLDivElement>(null), [scale,setScale]=useState(.2);
  const resources=useSliceResources();
  const layout=useMemo(()=>resolvePageLayout(page,source?(resources.forPage?.(page)??resources).sizes:undefined),[page,source,resources]);
  const displayNodes=source?nodes.map(node=>({...node,frame:layout.nodes.get(node.id)?.absolute??node.frame})):nodes;
  const w=canvasSize?.width??asset?.width??page.frame.width,h=canvasSize?.height??asset?.height??page.frame.height;
  const fitWidth=fitSize?.width??w,fitHeight=fitSize?.height??h;
  useEffect(()=>{
    const observer=new ResizeObserver(([entry])=>setScale(Math.min(entry.contentRect.width/fitWidth,entry.contentRect.height/fitHeight)));
    if(ref.current) observer.observe(ref.current);
    return ()=>observer.disconnect();
  },[fitWidth,fitHeight]);
  const marks=new Map(changes.map(ch=>[ch.id,ch]));
  const overlays=[...new Set([...marks.keys(),selected])].map(id=>{
    const change=marks.get(id), node=displayNodes.find(n=>n.id===id);
    const frame=(node ?? (change?.kind==="delete"?old.find(n=>n.id===id):undefined))?.frame;
    if(!frame || scale<=0)return null;
    return <div key={id} className="sync-box" data-kind={change?.kind} data-selected={id===selected} data-ghost={!node}
      style={{left:frame.x,top:frame.y,width:frame.width,height:frame.height,borderWidth:(id===selected?2:1)/scale}}>
      {change && <b style={{fontSize:12/scale}}>{changeSymbols[change.kind]}</b>}</div>;
  });
  return <div className="sync-preview checkerboard" ref={ref}>
    <div style={{width:w*scale,height:h*scale,position:"relative"}}><div className="sync-surface" data-selectable={!!onSelect} style={{width:w,height:h,transform:`scale(${scale})`,background:page.background??"#fff"}}
      onClick={event=>{
        if(!onSelect)return;
        const direct=(event.target as HTMLElement).closest<HTMLElement>("[data-node-id]")?.dataset.nodeId;
        if(direct && displayNodes.some(node=>node.id===direct)) {onSelect(direct);return;}
        const bounds=event.currentTarget.getBoundingClientRect();
        const hit=syncPreviewHitNode(displayNodes,old,(event.clientX-bounds.left)*w/bounds.width,(event.clientY-bounds.top)*h/bounds.height);
        if(hit)onSelect(hit);
      }}>
      {asset ? <img src={asset.preview} alt="美术 PSD 合成图"/> : source
        ? <CanvasPageSurface page={page} resources={resources} mode={resourceMode} source={source} scopeId={null} outlines={false}/>
        : <SliceResourcesProvider value={{...resources,mode:resourceMode}}>{orderedNodes(page).map(n=><NodeView key={n.id} node={n} page={page} geometry={layout.nodes.get(n.id)}/>)}</SliceResourcesProvider>}
      {overlays}
    </div></div>
  </div>;
}
function PsdSyncPrototypePreview({documentId,source,page,...props}:Omit<SyncPreviewProps,"asset"|"resourceMode"> & {documentId:string;source:PsdAsset}) {
  const preview=useMemo(()=>bindPrototypePsd(page,documentId,source,true),[page,documentId,source]);
  const pages=useMemo(()=>[preview],[preview]);
  const assets=useMemo(()=>[source],[source]);
  const pageAssets=useMemo(()=>({[page.id]:source}),[page.id,source]);
  const resources=useRuntimeResources(assets,pages,undefined,"art",pageAssets);
  return <SliceResourcesProvider value={resources}>
    <SyncPreview {...props} page={preview} source={source} resourceMode="art"/>
  </SliceResourcesProvider>;
}
export interface SyncSession { document:GameFlowDocument; page:GameFlowPage; components:ReadonlyMap<string,PsdComponentInstance>; componentTargets:ReadonlyMap<string,ComponentPsdTarget>; sources:CanvasSources; makeId:()=>string; source?:Side }
function changeTitle(change: Change) {
  if (change.property === "style.fontSize") return "字号";
  if (change.representation === "psd-list-cells") return "列表项智能对象";
  if (change.representation === "psd-default-image") return "内置默认图片";
  if (change.representation === "psd-smart-object") return "PSD 图层类型";
  if (change.representation === "psd-component-layers") return "智能对象图层";
  if (change.representation === "psd-component-source") return "组件源 PSD";
  return fieldNames[change.field];
}
interface Props { session:SyncSession; loadedAsset?:PsdAsset; close():void; apply(page:GameFlowPage,checkOnly?:boolean):void }
export function PageSyncDialog({session,loadedAsset,close,apply}:Props) {
  const {page,document:doc,components}=session, dialog=useRef<HTMLDialogElement>(null);
  const fixedSource=session.source;
  const {size,resizeEdgeProps}=useSyncDialogSize({storageKey:"gameflow.pagePsdSync.size.v2",defaultWidth:1280,defaultHeight:760,minWidth:360,minHeight:300});
  const treeWidth=useSyncTreeWidth();
  const canReview = isBrowserPreview || !!document.querySelector('meta[name="gameflow-page-psd-sync"][content="1"]');
  const [reviewedAsset,setAsset]=useState<PsdAsset>(), [error,setError]=useState(""), [busy,setBusy]=useState(false);
  const asset = canReview ? reviewedAsset : loadedAsset;
  const [pairs,setPairs]=useState(new Map<string,string>());
  const [selected,select]=useState(""), [expanded,setExpanded]=useState(new Set<string>([""]));
  const [reveal,setReveal]=useState(0);
  const [choices,setChoices]=useState<Record<string,Decision>>({}), [review,setReview]=useState(false);
  const [reload,setReload]=useState(0);
  const [componentPsds, setComponentPsds] = useState<Awaited<ReturnType<typeof loadComponentPsds>>>();
  useEffect(()=>{const d=dialog.current!;d.showModal();return ()=>d.close();},[]);
  useEffect(()=>{
    if (!canReview) return;
    let active=true;
    setAsset(undefined);setComponentPsds(undefined);setError("");setChoices({});setPairs(new Map());setReview(false);
    Promise.all([
      requestPsd({action:"review",pageId:page.id,expected:page.artPsd}),
      loadComponentPsds(fixedSource === "psd" ? new Map() : session.componentTargets),
    ]).then(([r, sources])=>{
      if (!r || r.asset.documentId!==page.artPsd?.documentId) throw new Error("页面 PSD 绑定已变化。");
      if(active) { setComponentPsds(sources); setAsset(r.asset); }
    }).catch(e=>{if(active)setError(String(e));});
    return ()=>{active=false;};
  },[session,reload,canReview]);
  const ids=useRef(new Map<string,string>());
  const comparison=useMemo(()=>{
    if(!asset) return {};
    try {
      return {data:comparePsdSession(session,asset,ids.current,pairs,componentPsds)};
    } catch(e){return {issue:String(e)};}
  },[session,asset,pairs,componentPsds]);
  const c=comparison.data, changes=c?.changes??[];
  const nodeList=useMemo(()=>{
    const union=new Map<string,SyncNode>();
    for(const n of [...c?.proto??[],...c?.psd??[],...c?.base?.nodes??[]]) if(!union.has(n.id)) union.set(n.id,n);
    return [...union.values()];
  },[c]);
  useEffect(()=>{
    if(!c) return;
    const open=new Set<string>([""]);
    for(const change of c.changes) {
      let parent=nodeList.find(n=>n.id===change.id)?.parent;
      while(parent && !open.has(parent)) {open.add(parent);parent=nodeList.find(n=>n.id===parent)?.parent;}
    }
    setExpanded(open);
    select(previous => previous && nodeList.some(node => node.id === previous) ? previous : c.changes[0]?.id ?? "");
  },[c,nodeList]);
  const decisions:Record<string,Decision>={...choices};
  for(const ch of changes) {
    if(fixedSource && ch.representation !== "psd-component-source") decisions[ch.key]=fixedSource;
    else if(!decisions[ch.key] && ch.suggested && (!ch.replacement || ch.suggested === ch.replacement || ch.suggested === "skip"))
      decisions[ch.key]=ch.suggested;
  }
  const stamp=JSON.stringify(decisions);
  const plan=useMemo<Partial<ReturnType<typeof planPsdSync>> & {issue?:string}>(()=>{
    if(!c)return {};
    try{
      return planPsdSync(session,asset!,c,decisions,componentPsds);
    }catch(e){return {issue:String(e)};}
  },[c,stamp,componentPsds]);
  const [copy,setCopy]=useState<{key:string;asset:PsdAsset;bytes:Uint8Array;nodes:SyncNode[]}>();
  const [copyIssue,setCopyIssue]=useState("");
  useEffect(()=>{
    let active=true;setCopy(undefined);setCopyIssue("");
    if(!canReview || !plan.push || !asset || !plan.trees || !c) return;
    const timer=setTimeout(async()=>{
      try{
        const output = await verifyPsdSyncCopy(session,asset,sourceBytes(asset),c,plan as ReturnType<typeof planPsdSync>,componentPsds);
        if(active)setCopy({key:stamp,...output});
      }catch(e){if(active)setCopyIssue(String(e));}
    },120);
    return ()=>{active=false;clearTimeout(timer);};
  },[plan,asset,canReview,componentPsds]);
  const node=nodeList.find(n=>n.id===selected), items=changes.filter(ch=>ch.members.includes(selected));
  const pending=changes.filter(ch=>!decisions[ch.key]).length, count=changes.filter(ch=>decisions[ch.key] && decisions[ch.key]!=="skip").length;
  const needBase=!!c && !c.base;
  const choose=(key:string,value:Decision)=>{setChoices(s=>({...s,[key]:value}));setReview(false);setError("");};
  async function commit() {
    if(!canReview || busy || !asset || !c || !plan.proto || !plan.trees)return;
    setBusy(true);setError("");
    try {
      let next={...plan.proto,psdSync:plan.base};
      apply(next,true);
      const fresh=await requestPsd({action:"review",pageId:page.id,expected:page.artPsd});
      if(!fresh || draftStamp(fresh.asset)!==draftStamp(asset))throw new Error("PSD 或切图配置已变化，请重新比较。");
      if(plan.push) {
        if(!copy || copy.key!==stamp)throw new Error("请先完成同步后预览。");
        const name=asset.name.replace(/\.psd$/i,"").slice(0,100)+"-sync-"+Date.now()+".psd";
        const existing = new Set(c.psd.map(node => node.id));
        const used = new Set(plan.trees.psd.filter(node => !existing.has(node.id) || plan.sourceUpdates?.has(node.id)).map(node => node.id));
        const checks = new Map(Array.from(componentPsds?.results ?? []).filter(([id]) => used.has(id))
          .map(([, item]) => [JSON.stringify(item.check), item.check]));
        const output=await requestPsd({action:"syncCopy",pageId:page.id,expected:page.artPsd,sourceHash:asset.sourceHash,
          reviewStamp:await reviewStamp(asset),name, componentChecks: [...checks.values()]},copy.bytes);
        if(!output)return;
        next={...next,artPsd:{documentId:output.asset.documentId,source:output.source},
          psdSync:coordinatedBase(doc.documentId,page.id,output.asset.documentId,c,{proto:plan.trees.proto,psd:copy.nodes})};
      }
      apply(next);close();
    } catch(e){setError(String(e));} finally{setBusy(false);}
  }
  function toggle(id:string){setExpanded(prev=>{const s=new Set(prev);if(s.has(id))s.delete(id);else s.add(id);return s;});}
  function selectPreview(id:string) {
    const parents=new Set<string>([""]);
    for(let parent=nodeList.find(node=>node.id===id)?.parent;parent && !parents.has(parent);parent=nodeList.find(node=>node.id===parent)?.parent) parents.add(parent);
    setExpanded(previous=>new Set([...previous,...parents]));
    select(id);
    setReveal(value=>value+1);
  }
  function pairLayer(layerId: string) {
    setPairs(current => new Map(current).set(layerId, selected));
    setChoices({});
    setReview(false);
    setError("");
  }
  const shown=canReview && plan.trees?plan.trees:c;
  const previewPush=canReview && plan.push;
  const selectedLayer=asset?.layers.find(l=>l.metadata.layerId===c?.psd.find(n=>n.id===selected)?.layer);
  const layers=useMemo(() => asset ? sliceLayers(asset.layers) : [], [asset]);
  const artChildren=selectedLayer ? layers.filter(l=>l.parentKey===selectedLayer.key).map(l=>l.name) : [];
  const message=error || comparison.issue || plan.issue || copyIssue;
  return <dialog ref={dialog} className="floating-panel workbench-dialog page-sync-dialog" aria-labelledby="page-sync-title" style={{width:size.width,height:size.height}}
    onCancel={e=>{e.preventDefault();if(!busy)close();}}>
    <DialogHeading heading={fixedSource==="proto"?"原型 → PSD":fixedSource==="psd"?"PSD → 原型":"PSD 同步"} headingId="page-sync-title" closeLabel="关闭同步窗" onClose={close} closeDisabled={busy}>
      <span title={page.artPsd?.source}>{page.name} / {page.artPsd?.source}</span>
    </DialogHeading>
    <div ref={treeWidth.layoutRef} className="sync-layout psd-sync-layout" style={treeWidth.style}><SyncTree page={page} nodes={nodeList} changes={changes} loading={!c}
      selected={selected} expanded={expanded} reveal={reveal} onToggle={toggle} onSelect={select} />
      <section className="sync-main psd-sync-main">
        {asset && shown && <div className="sync-boards"><figure><figcaption>原型</figcaption><PsdSyncPrototypePreview documentId={doc.documentId} source={asset} page={canReview && plan.proto?plan.proto:page} nodes={shown.proto} selected={selected} changes={changes} old={c?.base?.nodes??[]} onSelect={selectPreview}/></figure>
        <figure><figcaption>美术 PSD</figcaption>{previewPush && !copy ? <div className="sync-preview checkerboard">{copyIssue?"此项暂无法写出":"正在生成同步预览…"}</div>:<SyncPreview page={page} asset={previewPush?copy?.asset:asset} nodes={shown.psd} selected={selected} changes={changes} old={c?.base?.nodes??[]} onSelect={selectPreview}/>}</figure></div>}</section>
      <aside className="sync-detail" aria-label="同步属性详情">
        {!canReview && <p role="alert">当前扩展宿主版本较旧，仅可查看已加载的页面。请按 F1 执行「开发人员: 重新加载窗口」，再打开同步。</p>}
        {canReview && !asset && !error && <p>正在读取绑定的 PSD…</p>}
        {canReview && needBase && <p>首次对照。确认对应关系后可建立共同基线。</p>}
        {c && !changes.length && <p>文字与结构已一致</p>}
        {componentPsds && Array.from(new Set(componentPsds.errors.values())).map(issue => <p role="alert" key={issue}>{issue}</p>)}
        {c && items.map(ch => <SyncChange key={ch.key} comparison={c} change={ch} title={changeTitle(ch)}
          decision={decisions[ch.key]} disabled={busy || !canReview} onChoose={value => choose(ch.key, value)}
          targetLabel="PSD" pageName={page.name} fixedSource={ch.representation === "psd-component-source" ? undefined : fixedSource}>
          {ch.field === "exist" && !!artChildren?.length && <p>随组处理　{artChildren.join("、")}</p>}
        </SyncChange>)}
        {asset && c && node && !c.psd.some(n => n.id === node.id) && c.proto.some(n => n.id === node.id) &&
          <PsdSyncLayerPicker key={node.id} layers={layers} comparison={c} documentId={doc.documentId}
            pageId={page.id} disabled={busy || !canReview} onConfirm={pairLayer} />}
        {review && c && <fieldset><legend>本轮应用明细</legend>{changes.map(ch => <p key={ch.key}>
          {nodeList.find(n => n.id === ch.id)?.name} · {changeTitle(ch)}　{describeDecision(c, ch, decisions[ch.key], "PSD", page.name)}
        </p>)}</fieldset>}
        {message && <p role="alert">{message} {canReview && <button disabled={busy} onClick={()=>setReload(n=>n+1)}>重新比较</button>}</p>}
      </aside><div className="sync-tree-divider" {...treeWidth.dividerProps}/></div>
    <footer><span>待决定 {pending} 项　·　已选 {count} 项</span><Button size="sm" disabled={!canReview || busy || !c || pending>0 || (!count && !plan.baselineChanged) || !!plan.issue || !!(review && plan.push && !copy)}
      onClick={()=>{if(review)void commit();else {setError("");setReview(true);}}}>{busy?"正在应用…":review?"确认应用":!count && !pending && plan.baselineChanged?(needBase?"建立基线":"记录一致变更"):"预演应用"}</Button></footer>
    {syncDialogResizeEdges.map(edge=><span key={edge} className="sync-resize-edge" data-edge={edge} aria-hidden="true" {...resizeEdgeProps(edge)}/>)}
  </dialog>;
}

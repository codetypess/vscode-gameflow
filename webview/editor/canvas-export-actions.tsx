import { DialogHeading } from "../components/dialog-heading";
import { PrefabSyncIcon, PsdSyncIcon } from "../components/sync-icons";
import {useEffect,useRef,useState,type ReactNode} from "react";
import {createPortal} from "react-dom";
import * as DropdownMenu from "@radix-ui/react-dropdown-menu";
import {ArrowRight, ChevronRight, Link2Off, MoreHorizontal, Pin} from "lucide-react";
import type {GameFlowDocument,GameFlowPage} from "../../shared/model";
import type {CanvasSources} from "../../shared/canvas-references";
import {planListPrefabExport} from "../../shared/list-prefab-export";
import {prefabExportNameIssue} from "../../shared/prefab-export-name";
import {prefabExportDirectoryError} from "../../shared/export-directory";
import {composeCanvasPage} from "../../shared/canvas-instances";
import {nodeSlots,prefabFileName,type PrefabExportBatch,type PrefabPlan,type PrefabTarget} from "../../shared/prefab-export";
import {initialPrefabBase,inspectPrefab,prefabImageChangeKey,prefabTarget,type PrefabReview,type PrefabSyncMode} from "../../shared/prefab-sync";
import {PrefabSyncDialog,prefabSyncLabels,type PrefabMerge} from "./prefab-sync-dialog";
import type {Resources} from "../runtime/resource-context";
import {browserHash,exportImageResolver,inspectPrefabTarget,commitPrefab} from "../runtime/prefab-export";
import {readPsdPrefabSource} from "../runtime/psd-prefab";
import type {WorkbenchSettingsUI} from "../workbench-settings";
import {Button} from "../components/ui/button";
import {Tooltip,TooltipContent,TooltipTrigger} from "../components/ui/tooltip";

interface ExportProps {
  historyScope: string | null;
  sources:CanvasSources;document:GameFlowDocument;page:GameFlowPage|null;sourcePage?:GameFlowPage;resources:Resources;settings:WorkbenchSettingsUI;disabled:boolean;psdDisabled:boolean;mappingError:boolean;
  prepare:(expected:GameFlowDocument,source:GameFlowPage,next:GameFlowPage)=>GameFlowDocument;
  bindImages:(document:GameFlowDocument,page:GameFlowPage)=>GameFlowPage;
  applyBrowser:(expected:GameFlowDocument,next:GameFlowDocument,scope:string|null)=>void;
  onNotice:(message:string)=>void;
  onPsdSync:()=>void;
  onPushPsd:()=>void;
  onPullPsd:()=>void;
  importPsdItem: ReactNode;
  psdItems: ReactNode;
  pageActionBusy: boolean;
  onUnbind: (kind: "psd" | "prefab") => void;
  renderPageMenu: (pageActions: ReactNode) => ReactNode;
}
type Snapshot=Awaited<ReturnType<typeof inspectPrefabTarget>>;
type ArtSource=Awaited<ReturnType<typeof readPsdPrefabSource>>;
interface PrefabOperation {
  historyScope: string | null;
  mode:PrefabSyncMode;source:GameFlowPage;doc:GameFlowDocument;snapshot:Snapshot;art?:ArtSource;
}
interface ReviewSession extends PrefabOperation {
  cells:Map<string,GameFlowPage>;plan:PrefabPlan;comparison:PrefabReview;
}
import { prototypeExportPage } from "../../shared/prototype-export-page";
function useSyncPin(action:"psd"|"prefab") {
  const key="gameflow.toolbar.pin."+action;
  const [pinned,setPinned]=useState(()=>{
    try { return localStorage.getItem(key)==="true"; }
    catch { return false; }
  });
  useEffect(()=>{
    function restore(event:StorageEvent) {
      if(event.key===key || event.key===null) setPinned(event.newValue==="true");
    }
    window.addEventListener("storage",restore);
    return ()=>window.removeEventListener("storage",restore);
  },[key]);
  function setPin(value:boolean) {
    setPinned(value);
    try { localStorage.setItem(key,String(value)); }
    catch { /* Keep the preference for the current session. */ }
  }
  return {pinned,setPin};
}
export function CanvasExportActions({document,sources,page,sourcePage,historyScope,resources,settings,onNotice,disabled,psdDisabled,mappingError,prepare,bindImages,applyBrowser,onPsdSync,onPushPsd,onPullPsd,importPsdItem,psdItems,pageActionBusy,onUnbind,renderPageMenu}:ExportProps){
  const [busy,setBusy]=useState(false),[session,setSession]=useState<ReviewSession|null>(null);
  const [missing,setMissing]=useState<{plan:PrefabPlan;finish:()=>Promise<void>}|null>(null);
  const [targetChoice,setTargetChoice]=useState<PrefabSyncMode|null>(null);
  const [unbind, setUnbind] = useState<{ kind: "psd" | "prefab"; documentId: string; pageId: string; path: string; psdId?: string } | null>(null);
  const unbindCurrent = unbind && unbind.documentId === document.documentId && unbind.pageId === sourcePage?.id &&
    (unbind.kind === "psd" ? unbind.path === sourcePage.artPsd?.source && unbind.psdId === sourcePage.artPsd?.documentId : unbind.path === sourcePage.prefabSync?.target);
  useEffect(() => { if (unbind && !unbindCurrent) setUnbind(null); }, [unbind, unbindCurrent]);
  function requestUnbind(kind: "psd" | "prefab") {
    const path = kind === "psd" ? sourcePage?.artPsd?.source : sourcePage?.prefabSync?.target;
    if (sourcePage && path) setUnbind({ kind, documentId: document.documentId, pageId: sourcePage.id, path, psdId: sourcePage.artPsd?.documentId });
  }
  const [recreate,setRecreate]=useState<{path:string;source:string;run:()=>Promise<void>}|null>(null);
  const saved=sourcePage?.prefabSync?.target;
  const target={name:page?prefabFileName(page):"",directory:document.exportDirectory};

  async function finish(operation:PrefabOperation,updated:GameFlowPage,batch:PrefabExportBatch,write:boolean,added:string[]) {
    const {doc,source,snapshot,mode,art}=operation;
    await art?.verify();
    const composedUpdated=art ? updated : composeCanvasPage(doc,updated,sources).page;
    const prepared=prepare(doc,source,composedUpdated), next=art ? doc : prepared;
    const guard={hash:snapshot.hash,writePrefab:write,added,source:art?"psd" as const:mode==="pull"?"prefab" as const:undefined};
    await commitPrefab(batch,snapshot,guard,next,()=>applyBrowser(doc,next,operation.historyScope),operation.historyScope);
    setSession(null);setMissing(null);resources.refresh();
    onNotice(mode==="pull"?"已从预制体更新原型。":(snapshot.prefab?"已同步 ":"已导出 ")+batch.name);
  }
  async function load(chosen:PrefabTarget,mode:PrefabSyncMode,refresh=false) {
    if(!page || !sourcePage) return;
    setBusy(true);setTargetChoice(null);
    try {
      const art=mode==="art"?await readPsdPrefabSource(document,sourcePage):undefined;
      const canonical=document.pages.find(item=>item.id===sourcePage.id) ?? sourcePage;
      const exportPage=art?.page ?? (mode==="push"?prototypeExportPage(canonical):canonical);
      const cellPlan=await planListPrefabExport(document,exportPage,sources,
        item=>art && item===art.page?art.resolve:exportImageResolver(resources.forPage?.(item)??resources),file=>inspectPrefabTarget(file,[]),chosen,mode==="pull"?"pull":"export",
        mode==="review" ? bindImages : undefined);
      const {plan}=cellPlan;
      const images=await Promise.all(plan.batch.images.map(async({path,description,base64})=>({
        path,nineGrid:description.nineGrid,sha256:art?await browserHash(Uint8Array.from(atob(base64),c=>c.charCodeAt(0))):undefined
      })));
      const snapshot=await inspectPrefabTarget(chosen,images);
      Object.assign(plan.batch,{directory:chosen.directory,name:chosen.name});
      const path=prefabTarget(chosen);
      const operation={mode,doc:document,source:sourcePage,snapshot,art,historyScope};
      if(snapshot.prefab) {
        await cellPlan.locateDiskBindings(snapshot.prefab);
        const comparison=inspectPrefab(document,art?.page??canonical,path,snapshot.prefab,snapshot.metadata,cellPlan.refs,mode,{batch:plan.batch,skins:snapshot.skins,overrides:plan.overrides});
        setSession({...operation,cells:cellPlan.previews,plan,comparison});
      } else {
        if(mode==="pull") throw new Error("找不到来源预制体："+path);
        const next=art ? sourcePage : {...canonical,prefabSync:initialPrefabBase(document,canonical,path,plan.overrides)};
        const create=()=>finish(operation,next,plan.batch,true,[]);
        const generate=async()=>{if(plan.missing.length)setMissing({plan,finish:create});else await create();};
        if(refresh || saved===path)setRecreate({path,source:art?"PSD":"原型",run:generate});else await generate();
      }
    } catch(e){onNotice(String(e));}finally{setBusy(false);}
  }
  function exportPrefab(mode:PrefabSyncMode) {
    if(!page || !sourcePage || disabled || busy) return;
    if (mode !== "pull") {
      const directoryIssue = prefabExportDirectoryError(document.exportDirectory);
      if (directoryIssue) {
        settings.show("file");
        onNotice(directoryIssue);
        return;
      }
      const canonical = document.pages.find(item => item.id === sourcePage.id) ?? sourcePage;
      const issue = prefabExportNameIssue(document, canonical, mode === "art" ? undefined : sources);
      if (issue) { onNotice(issue); return; }
    }
    if(!settings.settings.prefabDirectory || mode!=="pull" && !settings.settings.resourceDirectory){
      settings.show();onNotice(mode==="pull"?"请选择预制体根目录。":"请选择资源和预制体导出根目录。");return;
    }
    if(saved && saved!==prefabTarget(target)) setTargetChoice(mode); else void load(target,mode);
  }
  async function applyMerge(merge:PrefabMerge) {
    if(!session)return;
    const updated=session.art?session.source:merge.page;
    const commit=()=>finish(session,updated,merge.batch,session.mode!=="pull" && merge.changed,merge.added);
    const templateNodes = new Set<string>();
    for (const cell of merge.batch.cells ?? []) if (cell.prefab) JSON.stringify(cell.prefab,(key,value)=>{
      if(key === "_$id" && typeof value === "string") templateNodes.add(value);
      return value;
    });
    const missing=session.plan.missing.filter(i=>session.mode==="art" || session.mode==="push" || merge.added.includes(i.nodeId) ||
      merge.appliedImages.has(prefabImageChangeKey(i.nodeId,i.slot)) || merge.appliedOverrides.has(i.nodeId) || templateNodes.has(i.nodeId));
    if(missing.length)setMissing({plan:{...session.plan,missing},finish:commit});else await commit();
  }
  const unavailable=disabled || busy;
  const psdUnavailable=psdDisabled || busy;
  const psdPin=useSyncPin("psd"), prefabPin=useSyncPin("prefab");
  const syncActions=[
    {label:"PSD 同步",Icon:PsdSyncIcon,disabled:psdUnavailable || !sourcePage?.artPsd,run:onPsdSync,...psdPin},
    {label:prefabSyncLabels.review,Icon:PrefabSyncIcon,disabled:unavailable || mappingError,run:()=>exportPrefab("review"),...prefabPin}
  ];
  const syncItem = ({label,Icon,disabled,run}: (typeof syncActions)[number]) =>
    <DropdownMenu.Item key={label} disabled={disabled} onSelect={run}><Icon size={15} aria-hidden="true"/><span>{label}</span></DropdownMenu.Item>;
  const unbindItems = <>
    <DropdownMenu.Separator className="layer-menu-separator" />
    <DropdownMenu.Item disabled={busy || pageActionBusy || !sourcePage?.artPsd} onSelect={() => requestUnbind("psd")}>
      <Link2Off size={15} /><span>解除 PSD 绑定</span>
    </DropdownMenu.Item>
    <DropdownMenu.Item disabled={busy || pageActionBusy || !sourcePage?.prefabSync} onSelect={() => requestUnbind("prefab")}>
      <Link2Off size={15} /><span>解除预制体绑定</span>
    </DropdownMenu.Item>
  </>;
  const pageActions = <>{psdItems}{syncActions.map(syncItem)}{unbindItems}</>;
  return <>
    {syncActions.filter(action=>action.pinned).map(({label,Icon,disabled,run})=>
      <Tooltip key={label}><TooltipTrigger asChild>
        <Button size="icon" variant="ghost" className="toolbar-button" aria-label={label} disabled={disabled} onClick={run}><Icon size={18} aria-hidden="true"/></Button>
      </TooltipTrigger><TooltipContent side="top">{label}</TooltipContent></Tooltip>
    )}
    <DropdownMenu.Root modal={false}>
      <Tooltip><TooltipTrigger asChild><DropdownMenu.Trigger asChild disabled={busy}><Button size="icon" variant="ghost" className="toolbar-button" aria-label="更多"><MoreHorizontal size={19}/></Button></DropdownMenu.Trigger></TooltipTrigger><TooltipContent side="top">更多</TooltipContent></Tooltip>
      <DropdownMenu.Portal><DropdownMenu.Content loop side="top" align="end" sideOffset={8} collisionPadding={12} className="layer-context-menu" onPointerDown={event=>event.stopPropagation()} onKeyDown={event=>event.stopPropagation()}>
        {importPsdItem}
        {psdItems}
        {syncActions.map(action=>
          <div className="sync-menu-row" key={action.label}>
            {syncItem(action)}
            <DropdownMenu.CheckboxItem className="sync-menu-pin" checked={action.pinned} aria-label={"固定"+action.label}
              title={(action.pinned?"取消固定":"固定到工具栏")+" · "+action.label} onCheckedChange={action.setPin} onSelect={event=>event.preventDefault()}>
              <Pin size={14} aria-hidden="true" fill={action.pinned?"currentColor":"none"}/>
            </DropdownMenu.CheckboxItem>
          </div>
        )}
        <DropdownMenu.Sub>
          <DropdownMenu.SubTrigger disabled={unavailable && psdUnavailable}><ArrowRight size={15}/><span>单向同步</span><ChevronRight size={14}/></DropdownMenu.SubTrigger>
          <DropdownMenu.Portal><DropdownMenu.SubContent loop sideOffset={3} collisionPadding={8} className="layer-context-menu" onPointerDown={event=>event.stopPropagation()}>
            <DropdownMenu.Item disabled={unavailable} onSelect={()=>exportPrefab("push")}>{prefabSyncLabels.push}</DropdownMenu.Item>
            <DropdownMenu.Item disabled={unavailable} onSelect={()=>exportPrefab("pull")}>{prefabSyncLabels.pull}</DropdownMenu.Item>
            <DropdownMenu.Item disabled={psdUnavailable} onSelect={onPushPsd}>原型 → PSD</DropdownMenu.Item>
            <DropdownMenu.Item disabled={psdUnavailable || !sourcePage?.artPsd} onSelect={onPullPsd}>PSD → 原型</DropdownMenu.Item>
          </DropdownMenu.SubContent></DropdownMenu.Portal>
        </DropdownMenu.Sub>
        {unbindItems}
      </DropdownMenu.Content></DropdownMenu.Portal>
    </DropdownMenu.Root>
    {createPortal(<>
    {renderPageMenu(pageActions)}
    {unbind && unbindCurrent && <ExportDialog title={unbind.kind === "psd" ? "解除 PSD 绑定" : "解除预制体绑定"} close={() => setUnbind(null)} actions={<>
      <Button variant="outline" onClick={() => setUnbind(null)}>取消</Button>
      <Button disabled={busy || pageActionBusy} onClick={() => { onUnbind(unbind.kind); setUnbind(null); }}>确认解除</Button>
    </>}>
      <p>确定解除画板「{sourcePage?.name}」与以下文件的绑定吗？</p><p>{unbind.path}</p>
    </ExportDialog>}
    {session && <PrefabSyncDialog mode={session.mode} asset={session.art?.asset} cells={session.cells} review={session.comparison} plan={session.plan} skins={session.snapshot.skins} resourceRoot={settings.settings.resourceDirectory} close={()=>setSession(null)} commit={applyMerge} reload={async()=>{setSession(null);await load(session.plan.batch,session.mode,true);}}/>}
    {recreate && <MissingTarget path={recreate.path} source={recreate.source} cancel={()=>setRecreate(null)} generate={()=>{setRecreate(null);setBusy(true);void recreate.run().catch(e=>onNotice(String(e))).finally(()=>setBusy(false));}}/>}
    {missing && <MissingResourcesDialog plan={missing.plan} onCancel={()=>setMissing(null)} onContinue={()=>{const action=missing.finish;setMissing(null);setBusy(true);void action().catch(e=>onNotice(String(e))).finally(()=>setBusy(false));}}/>}
    {targetChoice && saved && <TargetChoice previous={saved} current={prefabTarget(target)} select={p=>{if(!p){setTargetChoice(null);return;}const parts=p.split("/"),name=parts.pop()!;void load({name,directory:parts.join("/")||undefined},targetChoice);}}/>}
    </>, window.document.body)}
  </>;
}
function ExportDialog({title, close, children, actions}: {title: string; close: () => void; children: ReactNode; actions: ReactNode}) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const dialog = ref.current!;
    dialog.showModal();
    return () => dialog.close();
  }, []);
  return <dialog ref={ref} className="floating-panel workbench-dialog missing-resources-dialog" aria-label={title}
    onCancel={event => { event.preventDefault(); close(); }}>
    <DialogHeading heading={title} onClose={close} />
    <div className="dialog-body">{children}</div>
    <footer>{actions}</footer>
  </dialog>;
}

function MissingTarget({path,source,cancel,generate}:{path:string;source:string;cancel:()=>void;generate:()=>void}) {
  return <ExportDialog title="关联的预制体已移走或删除" close={cancel} actions={<>
    <Button variant="outline" onClick={cancel}>取消</Button><Button onClick={generate}>按当前{source}重新生成</Button>
  </>}><p>{path}</p></ExportDialog>;
}

function TargetChoice({previous,current,select}:{previous:string;current:string;select:(path?:string)=>void}) {
  return <ExportDialog title="选择预制体目标" close={()=>select()} actions={<Button variant="outline" onClick={()=>select()}>取消</Button>}>
    <p>页面的导出路径已变化。</p>
    <dl className="sync-values">
      <dt>已关联</dt><dd><Button variant="secondary" onClick={()=>select(previous)}>继续同步 {previous}</Button></dd>
      <dt>当前目标</dt><dd><Button variant="secondary" onClick={()=>select(current)}>使用 {current}</Button></dd>
    </dl>
  </ExportDialog>;
}

function MissingResourcesDialog({plan,onCancel,onContinue}:{plan:PrefabPlan;onCancel():void;onContinue():void}) {
  return <ExportDialog title="有资源缺失，是否继续导出？" close={onCancel} actions={<>
    <Button variant="outline" onClick={onCancel}>取消</Button><Button onClick={onContinue}>仍然导出</Button>
  </>}>
    <p>继续导出会保留缺失图片的引用，并输出页面结构、文字和其他正常资源。</p>
    <ul>{plan.missing.map(item=><li key={item.nodeId+item.slot}><strong>{item.nodeName} · {item.slot}</strong><code>{item.path}</code><span>{item.error}</span></li>)}</ul>
  </ExportDialog>;
}

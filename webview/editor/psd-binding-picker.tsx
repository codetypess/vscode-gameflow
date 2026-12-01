import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { Box, ChevronDown, ChevronRight, FileImage, Folder, ImageIcon, Link2, Type } from "lucide-react";
import { DialogHeading } from "../components/dialog-heading";
import { Button } from "../components/ui/button";
import { ScrollArea } from "../components/ui/scroll-area";
import type { PagePsdActions } from "../runtime/page-psd";
import { isPsdLayerPath, nextPsdLayerPath } from "../../shared/psd-binding-source";
import { readEmbeddedPsd } from "../../shared/psd-smart-object-binding";
import type { PsdAsset, PsdLayer } from "../../shared/psd-meta";
import { psdTask } from "../psd/io";
import { syncDialogResizeEdges, useSyncDialogSize } from "./use-sync-dialog-size";

interface LayerRow {
  layer?: PsdLayer;
  path: string;
  parent: string;
  label: string;
  depth: number;
  expandable: boolean;
  expanded: boolean;
  bindable: boolean;
}
type EmbeddedPreview = { asset?: PsdAsset; error?: string };
const wholePsdLabel = "整个 PSD";

function visibleLayers(root: PsdAsset | undefined, toggled: ReadonlySet<string>, embedded: ReadonlyMap<string, EmbeddedPreview>) {
  const rows: LayerRow[] = [];
  function visitAsset(asset: PsdAsset, prefix: string, label: string, depth: number) {
    const children = new Map<number | null, PsdLayer[]>();
    for (const layer of asset.layers) {
      const siblings = children.get(layer.parentKey) ?? [];
      siblings.push(layer);
      children.set(layer.parentKey, siblings);
    }
    function visit(parent: number | null, prefix: string, label: string, depth: number) {
      const counts = new Map<string, number>();
      for (const layer of children.get(parent) ?? []) {
        const layerName = layer.name || "未命名";
        const path = nextPsdLayerPath(layerName, counts, prefix);
        const title = label ? label + " / " + layerName : layerName;
        const bindable = !!layer.smartObject?.contents && isPsdLayerPath(path);
        const expandable = children.has(layer.key) || bindable && !!layer.smartObject?.contents?.length;
        const expanded = expandable && (layer.group ? !toggled.has(path) : toggled.has(path));
        rows.push({ layer, path, parent: prefix, label: title, depth, expandable, expanded, bindable });
        if (!expanded) continue;
        if (layer.group) visit(layer.key, path, title, depth + 1);
        else {
          const content = embedded.get(path)?.asset;
          if (content) visitAsset(content, path, title, depth + 1);
        }
      }
    }
    visit(null, prefix, label, depth);
  }
  if (root) {
    const expandable = root.layers.length > 0;
    const expanded = expandable && !toggled.has("");
    rows.push({ path: "", parent: "", label: wholePsdLabel, depth: 1, expandable, expanded, bindable: false });
    if (expanded) visitAsset(root, "", "", 2);
  }
  return rows;
}

export function PsdBindingPicker({ name, bytes, finish }: NonNullable<PagePsdActions["bindingChoice"]>) {
  const dialog = useRef<HTMLDialogElement>(null);
  const tree = useRef<HTMLDivElement>(null);
  const { size, resizeEdgeProps } = useSyncDialogSize({
    storageKey: "gameflow.psdBindingPicker.size.v1",
    defaultWidth: 1100,
    defaultHeight: 740,
    minWidth: 360,
    minHeight: 300,
    viewportMargin: 24,
  });
  const [path, setPath] = useState<string>();
  const [root, setRoot] = useState<PsdAsset>();
  const [error, setError] = useState("");
  const [toggled, setToggled] = useState<Set<string>>(new Set());
  const [embedded, setEmbedded] = useState(new Map<string, EmbeddedPreview>());
  const requested = useRef(new Set<string>());
  useEffect(() => {
    dialog.current?.showModal();
    tree.current?.focus();
  }, []);
  useEffect(() => {
    let current = true;
    void psdTask<PsdAsset>("read", bytes.slice().buffer, name).then(asset => {
      if (current) setRoot(asset);
    }, issue => { if (current) setError(String(issue).replace(/^Error: /, "")); });
    return () => { current = false; };
  }, [bytes, name]);

  const rows = useMemo(() => visibleLayers(root, toggled, embedded), [root, toggled, embedded]);
  const selected = rows.find(row => row.path === path);
  const wholeFile = selected?.path === "";
  const inner = selected?.bindable ? embedded.get(selected.path) : undefined;
  const preview = wholeFile ? root?.preview : selected?.bindable ? inner?.asset?.preview : selected?.layer?.image;
  const canBind = wholeFile || !!inner?.asset;

  function loadEmbedded(row: LayerRow) {
    if (!row.bindable || requested.current.has(row.path)) return;
    requested.current.add(row.path);
    void (async () => {
      let result: EmbeddedPreview;
      try {
        const entry = readEmbeddedPsd(bytes, row.path);
        result = { asset: await psdTask<PsdAsset>("read", entry.bytes.slice().buffer, entry.name) };
      } catch (issue) {
        result = { error: String(issue).replace(/^Error: /, "") };
      }
      setEmbedded(current => new Map(current).set(row.path, result));
    })();
  }

  function select(row: LayerRow) {
    setPath(row.path);
    loadEmbedded(row);
  }

  function toggle(row: LayerRow) {
    if (!row.expandable) return;
    if (!row.expanded) loadEmbedded(row);
    else if (path && (row.path === "" || path.startsWith(row.path + "/"))) select(row);
    setToggled(current => {
      const next = new Set(current);
      if (next.has(row.path)) next.delete(row.path);
      else next.add(row.path);
      return next;
    });
  }

  function navigate(event: KeyboardEvent) {
    const index = selected ? rows.indexOf(selected) : -1;
    let next: LayerRow | undefined;
    switch (event.key) {
      case "ArrowDown": next = rows[Math.min(index + 1, rows.length - 1)]; break;
      case "ArrowUp": next = rows[Math.max(0, index - 1)]; break;
      case "Home": next = rows[0]; break;
      case "End": next = rows.at(-1); break;
      case "ArrowRight":
        if (selected?.expanded && rows[index + 1]?.parent === selected.path) next = rows[index + 1];
        else if (selected && !selected.expanded) toggle(selected);
        break;
      case "ArrowLeft":
        if (selected?.expanded) toggle(selected);
        else if (selected?.path) next = rows.find(row => row.path === selected.parent);
        break;
      default: return;
    }
    event.preventDefault();
    if (next) {
      select(next);
      tree.current?.querySelector<HTMLElement>(`[data-layer-path="${CSS.escape(next.path)}"]`)?.scrollIntoView({ block: "nearest" });
    }
  }

  return <dialog ref={dialog} className="floating-panel workbench-dialog psd-binding-dialog" aria-labelledby="psd-binding-title" style={size}
    onCancel={event => { event.preventDefault(); finish(); }} onKeyDown={event => event.stopPropagation()}>
    <DialogHeading heading="选择 PSD 绑定目标" headingId="psd-binding-title" onClose={() => finish()}><span title={name}>{name}</span></DialogHeading>
    <div className="psd-binding-content">
      <section className="psd-binding-pane">
        <h3>图层</h3>
        <ScrollArea className="psd-binding-scroll" label="PSD 图层" viewportRef={tree}
          viewportProps={{ role: "tree", onKeyDown: navigate, "aria-activedescendant": selected && "psd-binding-row-" + rows.indexOf(selected) }}>
          {error ? <p role="alert">{error}</p> : !root ? <p role="status">正在读取图层…</p> : rows.map((row, index) => {
            const { layer } = row;
            const label = layer ? layer.name || "未命名" : wholePsdLabel;
            const Icon = !layer ? FileImage : layer.smartObject ? Box : layer.group ? Folder : layer.text ? Type : ImageIcon;
            return <div key={row.path} id={"psd-binding-row-" + index} role="treeitem" aria-label={label} aria-level={row.depth}
              aria-expanded={row.expandable ? row.expanded : undefined} aria-selected={path === row.path}
              className="psd-binding-row" data-layer-path={row.path} title={row.label}
              style={{ paddingLeft: 8 + Math.min(row.depth - 1, 10) * 14 }}
              onClick={() => { select(row); tree.current?.focus({ preventScroll: true }); }}>
              {row.expandable ? <button type="button" tabIndex={-1} className="psd-binding-toggle"
                aria-label={(row.expanded ? "折叠 " : "展开 ") + label}
                onClick={event => { event.stopPropagation(); toggle(row); tree.current?.focus({ preventScroll: true }); }}>
                {row.expanded ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
              </button> : <span className="psd-binding-toggle" />}
              <Icon size={14} className={layer?.smartObject ? "psd-binding-object-icon" : undefined} aria-hidden="true" />
              <span className="psd-binding-layer-name">{label}</span>
            </div>;
          })}
        </ScrollArea>
      </section>
      <section className="psd-binding-pane" aria-label="图层预览">
        <h3>预览{selected && <span title={selected.label}>{selected.label}</span>}</h3>
        <div className="psd-binding-preview checkerboard" aria-live="polite">
          {preview ? <img src={preview} alt={wholeFile ? wholePsdLabel : selected?.layer?.name || "图层预览"} /> : <p>
            {!selected ? "选择图层以预览" : inner?.error ?? (selected.bindable && !inner ? "正在读取智能对象…" : "没有可预览的像素")}
          </p>}
        </div>
      </section>
    </div>
    <footer>
      <span>{selected && !wholeFile && !selected.bindable ? "请选择整个 PSD 或内嵌智能对象" : ""}</span>
      <Button type="button" variant="outline" onClick={() => finish()}>取消</Button>
      <Button type="button" className="gap-1" disabled={!canBind} onClick={() => { if (canBind) finish(selected?.path); }}>
        <Link2 size={14} aria-hidden="true" />绑定
      </Button>
    </footer>
    {syncDialogResizeEdges.map(edge => <span key={edge} className="sync-resize-edge" data-edge={edge} aria-hidden="true" {...resizeEdgeProps(edge)} />)}
  </dialog>;
}

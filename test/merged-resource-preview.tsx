import { useMemo, useState } from "react";
import { createRoot } from "react-dom/client";
import { bindPrototypePsd } from "../shared/psd-prototype";
import type { PsdAsset, PsdLayer } from "../shared/psd-meta";
import type { GameFlowPage } from "../shared/model";
import type { ResourceMode } from "../shared/image-slots";
import { useRuntimeResources } from "../webview/runtime/resources";
import { CanvasPageSurface } from "../webview/editor/canvas-page-surface";
import "../webview/style.css";

function png(color: string, width = 12, height = 8) {
  const canvas = document.createElement("canvas"); canvas.width = width; canvas.height = height;
  const ctx = canvas.getContext("2d")!; ctx.fillStyle = color; ctx.fillRect(0, 0, width, height);
  return canvas.toDataURL();
}
const red = png("red"), blue = png("blue"), green = png("lime", 20, 10);
const ref = (id: string) => ({ path: "unclassified/" + id + ".png", source: { documentId: "art", layerId: id } });
const base: GameFlowPage = { id: "board", name: "混合", kind: "screen", artPsd: { documentId: "art", source: "art.psd" }, frame: { x: 0, y: 0, width: 600, height: 320 }, nodes: [
  { id: "match", name: "match", type: "image", frame: { x: 5, y: 5, width: 60, height: 40 }, image: { builtin: "button/green" }, widget: { useSourceSize: true } },
  { id: "builtin", name: "unmatched", type: "image", frame: { x: 85, y: 5, width: 60, height: 40 }, image: { builtin: "button/green" } },
  { id: "custom", name: "custom", type: "image", frame: { x: 165, y: 5, width: 60, height: 40 }, image: { custom: { id: "a".repeat(64), name: "绿色", width: 20, height: 10, dataUri: green } } },
  { id: "import", name: "removed", type: "image", frame: { x: 245, y: 5, width: 60, height: 40 }, image: { art: ref("removed") }, imageData: green, widget: { useSourceSize: true } },
  { id: "ambiguous", name: "duplicate", type: "image", frame: { x: 325, y: 5, width: 60, height: 40 }, image: { builtin: "button/green", art: ref("duplicate") } },
  { id: "button", name: "button", type: "button", frame: { x: 5, y: 85, width: 80, height: 40 }, normalSkin: { builtin: "button/green" }, selectedSkin: { art: ref("selected") }, widget: { selected: true } },
  { id: "disabled", name: "button", type: "button", frame: { x: 105, y: 85, width: 80, height: 40 }, normalSkin: { builtin: "button/green" }, selectedSkin: { builtin: "button/yellow" }, disabledSkin: { builtin: "button/red" }, widget: { disabled: true } },
  { id: "empty", name: "empty", type: "image", frame: { x: 205, y: 85, width: 60, height: 40 }, image: null, imageData: green },
  { id: "legacy", name: "legacy", type: "image", frame: { x: 285, y: 85, width: 60, height: 40 }, sliceResource: ref("match"), imageData: green },
  { id: "group", name: "group", type: "container", frame: { x: 5, y: 160, width: 160, height: 100 } },
  { id: "hierarchy", name: "match", parentId: "group", type: "image", frame: { x: 5, y: 5, width: 60, height: 40 }, image: { builtin: "button/yellow" } },
  { id: "currency", name: "PSD 文字", type: "text", text: "256W\u0003", frame: { x: 200, y: 160, width: 100, height: 30 } }
] };
// Give the disabled control a distinct hierarchy so the selected control maps uniquely.
base.nodes.find(n => n.id === "disabled")!.name = "disabled";
function layer(key: number, name: string, parentKey: number | null = null, group = false): PsdLayer {
  return { key, parentKey, nativeId: key + 1, name, group, left: 0, top: 0, width: 12, height: 8, hidden: false, identityOrigin: "embedded",
    metadata: { namespace: "com.codetypes.gameflow", version: 1, documentId: "art", layerId: name === "@selected" ? "selected" : name },
    config: { enabled: false, name }, image: group ? undefined : red };
}
const initial: PsdAsset = { documentId: "art", name: "art.psd", sourceHash: "a".repeat(64), width: 600, height: 320, preview: red, hasEmbeddedIdentity: true,
  layers: [layer(0, "match"), layer(1, "button", null, true), layer(2, "@selected", 1), layer(3, "duplicate"), layer(4, "duplicate")] };

function Fixture() {
  const [state, setState] = useState("ready"), [mode, setMode] = useState<ResourceMode>("art");
  const asset = useMemo(() => state === "missing" ? undefined : { ...initial, sourceHash: (state === "updated" ? "b" : "a").repeat(64),
    layers: initial.layers.map(l => ({ ...l, image: l.group ? undefined : state === "updated" ? blue : red })) }, [state]);
  const page = useMemo(() => asset ? bindPrototypePsd(base, "document", asset, true) : base, [asset]);
  const pages = useMemo(() => [page], [page]);
  const assets = useMemo(() => asset ? { board: asset } : {}, [asset]);
  const resources = useRuntimeResources([], pages, undefined, mode, assets);
  const selected = resources.forPage!(page);
  const adjusted = state === "loading" || state === "error" ? { ...selected, resolve: () => state === "loading" ? { status: "loading" as const } : { status: "error" as const, error: "切图失败" } } : selected;
  return <>
    { ["ready", "missing", "updated", "loading", "error"].map(s => <button key={s} onClick={() => setState(s)}>{s}</button>) }
    <button onClick={() => setMode(mode === "art" ? "prefab" : "art")}>mode</button>
    <div id="fixture" style={{ position: "relative", width: 600, height: 320 }}>
      <CanvasPageSurface page={page} resources={{ ...adjusted, forPage: () => adjusted }} source={asset} mode={mode} scopeId={null} outlines={false}/>
    </div>
  </>;
}
createRoot(document.getElementById("root")!).render(<Fixture/>);

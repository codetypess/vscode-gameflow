import * as path from "node:path";
import { reconcileListCellInstances } from "../../shared/list-cell-instances";
import { loadCanvasSources } from "../../shared/canvas-references";
import { GAMEFLOW_SCHEMA_VERSION, parseGameFlowDocument, serializeGameFlowDocument, type GameFlowDocument, type GameFlowPage } from "../../shared/model";
import { syncChoices, type ArtifactJob } from "../../shared/artifact-job";
import type { Args } from "./arguments";
import type { ArtifactFiles } from "./files";

export function outputPath(file: string, suffix: string) {
  if (!file.toLowerCase().endsWith(suffix)) throw new Error("文件名须以 " + suffix + " 结尾 " + file);
  return path.resolve(file);
}
export async function openCanvas(files: ArtifactFiles, args: Args) {
  const file = outputPath(args.get("doc"), ".gameflow.json");
  const read = async (file: string) => parseGameFlowDocument((await files.required(file)).toString("utf8").replace(/^\uFEFF/,""));
  const doc = await read(file);
  const sources = await loadCanvasSources(doc, source=>read(path.resolve(path.dirname(file),source)));
  const save = (next: GameFlowDocument) => files.put(file,serializeGameFlowDocument({...reconcileListCellInstances(next,sources,doc),schemaVersion:GAMEFLOW_SCHEMA_VERSION}));
  const update = (page: GameFlowPage) => save({...doc,pages:doc.pages.map(p=>p.id===page.id?page:p)});
  function select() {
    const key = args.get("page");
    const id = doc.pages.find(p=>p.id===key);
    if (id) return id;
    const named = doc.pages.filter(p=>p.name===key);
    if (named.length !== 1) throw new Error("找不到唯一画板 " + key + "，请用 canvas-inspect 查看 ID。");
    return named[0];
  }
  return {doc,sources,file,save,update,select};
}
export type Canvas = Awaited<ReturnType<typeof openCanvas>>;
export async function syncOptions(args: Args, files: ArtifactFiles) {
  const direction = args.value("direction");
  const choices = args.value("choices");
  const values = choices ? JSON.parse((await files.required(choices)).toString("utf8")) : undefined;
  if (choices && (!values || typeof values !== "object" || Array.isArray(values) || Object.values(values).some(v=>!["proto","psd","skip"].includes(String(v))))) {
    throw new Error("--choices 需要差异 key 到 proto、psd 或 skip 的 JSON 对象。");
  }
  return { direction:direction === "push" ? "proto" : direction === "pull" ? "psd" : undefined,
    choices:values as Parameters<typeof syncChoices>[1], apply:args.has("apply") } satisfies Partial<ArtifactJob>;
}

import { randomUUID } from "node:crypto";
import * as path from "node:path";
import { createEmptyGameFlowDocument, createDefaultGameFlowDocument, serializeGameFlowDocument, GAMEFLOW_SCHEMA_VERSION } from "../../shared/model";
import { allocateElementId, reserveDocumentElementIds } from "../../shared/element-id";
import { duplicatePage } from "../../shared/editor-ops";
import { extractCanvasSelection, planCanvasApply, unbindCanvasInstance } from "../../shared/canvas-instances";
import { validCanvasSelections } from "../../shared/canvas-instance-data";
import { prefabExportDirectoryError } from "../../shared/export-directory";
import { Args, commands, help, type Command } from "./arguments";
import { ArtifactFiles, codec } from "./files";
import { openCanvas, outputPath } from "./canvas";
import { pagePsd, sliceOperation } from "./psd";
import { prefab } from "./prefab";
import { render } from "./renderer";

async function execute(args: Args,files: ArtifactFiles) {
  const command = args.command;
  if (command==="skill-install") {
    const subpath = ".agents/skills/gameflow-artifacts/SKILL.md";
    const source = await files.required(path.join(__dirname,"..",subpath));
    const target = path.resolve(args.get("project"),subpath);
    const existing = await files.read(target);
    if (!existing?.equals(source)) await files.put(target,source,args.has("force"));
    return {skill:target};
  }
  if (command==="canvas-create") {
    const file = outputPath(args.get("out"),".gameflow.json"), id = "gameflow-"+randomUUID();
    const doc = args.has("planning") ? createDefaultGameFlowDocument(id) : createEmptyGameFlowDocument(id,path.basename(file).slice(0,-14));
    if (args.has("title")) doc.title = args.get("title");
    await files.put(file,serializeGameFlowDocument(doc),args.has("force")); return {canvas:file,documentId:id};
  }
  if (!args.has("doc")) return sliceOperation(files,args);
  const canvas = await openCanvas(files,args);
  const {doc,sources} = canvas;
  if (command==="canvas-inspect") return {documentId:doc.documentId,exportDirectory:doc.exportDirectory,
    pages:doc.pages.map(({id,name,exportName,artPsd,prefabSync,nodes})=>({id,name,exportName,artPsd,prefab:prefabSync?.target,nodes:nodes.map(({id,name,type})=>({id,name,type}))}))};
  if (command.startsWith("psd-")) return pagePsd(files,args,canvas);
  if (command.startsWith("prefab-")) return prefab(files,args,canvas);
  const page = canvas.select();
  const reserved = new Set<string>();
  reserveDocumentElementIds(doc,reserved);
  const makeId = () => allocateElementId(reserved);
  switch (command) {
    case "component-apply": {
      const selection = args.value("selection");
      const selections = selection && JSON.parse((await files.required(selection)).toString("utf8"));
      if (selection && !validCanvasSelections(selections)) throw new Error("组件属性范围无效。");
      const plan = planCanvasApply(doc,sources,{pageId:page.id,ownerId:args.get("node"),selections});
      const source = plan.source ? path.resolve(path.dirname(canvas.file),plan.source) : canvas.file;
      if (args.has("apply")) {
        if (plan.source) await files.put(source,serializeGameFlowDocument(plan.sourceDocument));
        await canvas.save(plan.document);
      }
      return {source,fields:plan.fields,applied:args.has("apply")};
    }
    case "page-duplicate": {
      const copy = duplicatePage(page,makeId);
      await canvas.save({...doc,pages:[...doc.pages,copy]}); return {pageId:copy.id,name:copy.name};
    }
    case "component-extract":
    case "component-unbind": {
      const node = args.get("node");
      const next = command==="component-extract" ? extractCanvasSelection(doc,page.id,sources,node,makeId)
        : unbindCanvasInstance(doc,page.id,sources,node,args.has("recursive"),makeId);
      await canvas.save(next); return {pageId:page.id,node};
    }
    case "page-export-settings": {
      const dir = args.get("directory").replaceAll("\\","/");
      const error = prefabExportDirectoryError(dir);
      if (error) throw new Error(error);
      await canvas.save({...doc,schemaVersion:GAMEFLOW_SCHEMA_VERSION,exportDirectory:dir,pages:doc.pages.map(p=>p.id===page.id?{...p,exportName:args.get("name")}:p)});
      return {pageId:page.id,exportDirectory:dir,exportName:args.get("name")};
    }
    case "page-png": {
      const out = outputPath(args.get("out"),".png");
      const {bytes} = await render({action:"snapshot",document:doc,pageId:page.id,sources});
      await files.put(out,codec.decode(bytes!),args.has("force")); return {png:out};
    }
    default: throw new Error("未知命令 " + command);
  }
}
async function main() {
  const [name,...argv] = process.argv.slice(2);
  if (!name || ["--help","-h","help"].includes(name)) { console.log(help); return; }
  if (!Object.hasOwn(commands,name)) throw new Error("未知命令 " + name + "，运行 --help 查看命令。");
  const command = name as Command;
  if (argv.includes("--help") || argv.includes("-h")) { console.log(command+" "+commands[command]); return; }
  const files = new ArtifactFiles();
  const result = await execute(new Args(command,argv),files);
  console.log(JSON.stringify({ok:true,...result,files:await files.commit()}));
}
main().catch(error=>{console.error(JSON.stringify({ok:false,error:error instanceof Error ? error.message : String(error)})); process.exitCode=1;});

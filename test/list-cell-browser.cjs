const assert = require("node:assert/strict");
const { createServer: createHttpServer } = require("node:http");
const path = require("node:path");
const { chromium } = require(process.env.GAMEFLOW_PLAYWRIGHT_MODULE || "playwright");

(async () => {
  const {createServer} = await import("vite");
  const vite = await createServer({
    server: { middlewareMode: true, hmr: false },
    optimizeDeps: { entries: ["index.html"], include: ["react-dom/client"] },
    logLevel: "error"
  });
  const server = createHttpServer(vite.middlewares);
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  let browser;
  try {
    browser = await chromium.launch({channel:process.env.GAMEFLOW_BROWSER_CHANNEL || "msedge",headless:true});
    const page = await browser.newPage({viewport:{width:1400,height:900}});
    page.setDefaultTimeout(8000);
    const errors = [];
    page.on("pageerror",error=>errors.push(error.message));
    const box = (id,name,height,text) => ({
      id,name,exportName:name,kind:"screen",rootType:"UIBox",frame:{x:400,y:0,width:80,height},
      nodes:[{id:"label001",type:"text",name:"标签",text,frame:{x:0,y:0,width:80,height}}]
    });
    const doc = {schemaVersion:5,elementIdScheme:"nanoid-8",documentId:"list-demo",title:"列表",exportDirectory:"ui",requirements:[],interactions:[],pages:[
      {id:"page0001",name:"背包",exportName:"背包",kind:"screen",frame:{x:0,y:0,width:320,height:240},nodes:[
        {id:"list0001",name:"物品列表",type:"list",layout:{scrollType:2,wrapCount:1},frame:{x:20,y:20,width:160,height:91}}]},
      box("item0001","本地模板",30,"本地物品")
    ]};
    const external = {...doc,documentId:"external",pages:[box("item0002","外部模板",20,"跨文件物品")]};
    await page.addInitScript(doc=>{
      if (!localStorage.getItem("gameflow.prototype.v1")) localStorage.setItem("gameflow.prototype.v1",JSON.stringify(doc));
      let n=0;
      window.showDirectoryPicker=async()=> (await navigator.storage.getDirectory()).getDirectoryHandle(["resources","prefabs"][n++],{create:true});
    },doc);
    await page.goto("http://127.0.0.1:"+server.address().port);
    const button = name=>page.getByRole("button",{name,exact:true});
    await page.locator(".page-caption").first().dblclick();
    await page.locator('[data-layer-id="list0001"] .layer-name').click();
    const picker = page.getByRole("button",{name:/^选择渲染项，/});
    const cellName = page.locator(".cell-prefab-name");
    const dialog = page.getByRole("dialog",{name:"选择渲染项"});
    assert.equal(await cellName.innerText(),"未绑定");
    await cellName.click();
    assert.equal(await dialog.count(),0,"单击未绑定的名称区域只聚焦");
    await picker.click();
    await page.getByRole("button",{name:/本地模板/}).click();
    await dialog.getByRole("region",{name:"画布预览"}).getByText("本地物品",{exact:true}).waitFor();
    await dialog.getByRole("button",{name:"使用此渲染项",exact:true}).click();
    const cells = page.locator(".page-surface [data-cell-index]");
    await cells.nth(3).waitFor();
    assert.equal(await cells.count(),4);
    assert.equal(await cellName.innerText(),"本地模板");
    const layer = id => page.locator('[data-layer-id="' + id + '"]');
    const toggleOpen = async id => {
      const chevron = layer(id).locator(".tree-chevron");
      if (await chevron.getAttribute("aria-expanded") === "false") await chevron.click();
    };
    const rowId = await cells.nth(1).getAttribute("data-node-id");
    await toggleOpen("list0001");
    await toggleOpen(rowId);
    const rowName = layer(rowId).locator(".layer-name");
    await rowName.click({button:"right"});
    const menu = page.getByRole("menu",{name:"图层右键菜单"});
    assert.ok(await menu.getByRole("menuitem",{name:/删除节点/}).isDisabled());
    assert.ok(await menu.getByRole("menuitem",{name:/生成副本/}).isDisabled());
    await page.keyboard.press("Escape");
    await layer(rowId).locator("..").getByRole("button",{name:"标签",exact:true}).click();
    const field = page.getByLabel("文字内容",{exact:true});
    await field.fill("这一行的示例");
    await field.press("Tab");
    await page.locator(".page-surface").getByText("这一行的示例",{exact:true}).waitFor();
    const rowPsd = await page.evaluate(async root => {
      const { composeCanvasPage } = await import("/@fs/" + root + "/shared/canvas-instances.ts");
      const { generatePrototypePsd } = await import("/runtime/prototype-psd.ts");
      const { encodePsd } = await import("/runtime/page-psd.ts");
      const saved = JSON.parse(localStorage.getItem("gameflow.prototype.v1"));
      return encodePsd(await generatePrototypePsd(saved, composeCanvasPage(saved, saved.pages[0], {}).page));
    }, path.resolve(__dirname,"..").replaceAll("\\","/"));
    const readPsd = bytes => require("ag-psd").readPsd(bytes,{skipCompositeImageData:true,skipLayerImageData:true,skipThumbnail:true});
    const psd = readPsd(Buffer.from(rowPsd,"base64"));
    const placed = psd.children[0].children;
    assert.equal(placed.length,4);
    assert.equal(new Set(placed.map(row=>row.placedLayer.id)).size,2);
    const distinct = psd.linkedFiles.find(file=>file.id===placed[1].placedLayer.id);
    assert.equal(readPsd(distinct.data).children[0].text.text,"这一行的示例");
    await layer("list0001").locator(".layer-name").click();
    const height = page.getByRole("spinbutton",{name:"H",exact:true});
    await height.fill("60");
    await height.press("Enter");
    await page.waitForFunction(()=>document.querySelectorAll(".page-surface [data-cell-index]").length===2);
    assert.equal(await cells.nth(1).getAttribute("data-node-id"),rowId);
    await button("撤销 (Ctrl+Z)").click();
    await cells.nth(3).waitFor();
    assert.equal(await page.locator(".page-surface").getByText("这一行的示例",{exact:true}).count(),1);
    await cellName.click();
    assert.equal(await dialog.count(),0,"单击已绑定的名称只聚焦");
    await button("放大").click();
    const originalCamera = await page.locator(".canvas-world").evaluate(el => el.style.transform);
    await button("打开引用原型：本地模板").click();
    await page.locator('.page-editing[data-page-id="item0001"]').waitFor();
    await button("返回之前的原型").click();
    await button("选择渲染项，本地模板").waitFor();
    assert.equal(await page.locator(".canvas-world").evaluate(el => el.style.transform),originalCamera);
    assert.equal(await button("返回之前的原型").count(),0);
    await cellName.click();
    await page.keyboard.press("Delete");
    await button("选择渲染项，未绑定").waitFor();
    assert.equal(await cells.count(),0);
    await page.keyboard.press("Enter");
    const upload = page.waitForEvent("filechooser");
    await button("引用其他画布…").click();
    await (await upload).setFiles({name:"items.gameflow.json",mimeType:"application/json",buffer:Buffer.from(JSON.stringify(external))});
    await page.getByRole("button",{name:/外部模板/}).click();
    await dialog.getByRole("button",{name:"使用此渲染项",exact:true}).click();
    await cells.nth(4).waitFor();
    assert.equal(await cells.count(),5);
    assert.equal(await cellName.innerText(),"外部模板");
    await picker.click();
    assert.equal(await page.getByLabel("画布引用来源").inputValue(),"items.gameflow.json");
    await button("清除绑定").click();
    await button("选择渲染项，未绑定").waitFor();
    await picker.press("Enter");
    await page.getByLabel("画布引用来源").selectOption("items.gameflow.json");
    await page.getByRole("button",{name:/外部模板/}).click();
    await dialog.getByRole("button",{name:"使用此渲染项",exact:true}).click();
    await cells.nth(4).waitFor();
    await page.getByRole("combobox",{name:"滚动方向"}).selectOption("1");
    await page.waitForFunction(()=>document.querySelectorAll(".page-surface [data-cell-index]").length===2);
    await button("工作台设置").click();
    await button("选择资源导出根目录").click();
    await button("选择预制体导出根目录").click();
    await button("完成").click();
    await button("更多").click();
    await page.getByRole("menuitem",{name:"预制体同步",exact:true}).click();
    await page.waitForFunction(()=>JSON.parse(localStorage.getItem("gameflow.prototype.v1")).pages[0].prefabSync);
    await page.evaluate(async()=>{
      const root=await (await (await navigator.storage.getDirectory()).getDirectoryHandle("prefabs")).getDirectoryHandle("ui");
      const file=await root.getFileHandle("外部模板.lh");
      const record=JSON.parse(await (await file.getFile()).text());
      record._$child[0].text="引擎模板";
      const output=await file.createWritable();await output.write(JSON.stringify(record));await output.close();
    });
    await button("更多").click();
    await page.getByRole("menuitem",{name:"预制体同步",exact:true}).click();
    const boards=page.locator(".sync-boards figure");
    await boards.nth(1).locator("[data-cell-index]").first().waitFor();
    assert.equal(await boards.nth(0).locator("[data-cell-index]").count(),2);
    assert.equal(await boards.nth(1).locator("[data-cell-index]").count(),2);
    assert.match(await boards.nth(0).innerText(),/跨文件物品/);
    assert.match(await boards.nth(1).innerText(),/引擎模板/);
    const exported = await page.evaluate(async()=>{
      const root=await (await (await navigator.storage.getDirectory()).getDirectoryHandle("prefabs")).getDirectoryHandle("ui");
      const read=async name=>JSON.parse(await (await (await root.getFileHandle(name)).getFile()).text());
      return {screen:await read("背包.lh"),cell:await read("外部模板.lh"),meta:await read("外部模板.lh.meta")};
    });
    const game = await browser.newPage();
    const runtimeUrl = new URL("/laya-test",page.url()).href;
    await game.route(runtimeUrl,route=>route.fulfill({contentType:"text/html",body:"<!doctype html><body></body>"}));
    await game.goto(runtimeUrl);
    const example=path.resolve(__dirname,"../examples/laya-gameflow");
    for(const lib of ["laya.core","laya.webgl_2D","laya.d3","laya.webgl_3D","laya.ui"])
      await game.addScriptTag({path:path.join(example,"engine/libs",lib+".js")});
    const bundle=await require("esbuild").build({stdin:{contents:'import "./index";',
      resolveDir:path.join(example,"src/core/ui")},bundle:true,write:false,format:"iife",tsconfigRaw:{compilerOptions:{experimentalDecorators:true,useDefineForClassFields:false}}});
    await game.addScriptTag({content:bundle.outputFiles[0].text});
    const actual=await game.evaluate(async ({screen,cell,meta})=>{
      await Laya.init(320,240);
      const template=new Laya.PrefabImpl(null,cell);
      Laya.loader.cacheRes("res://"+meta.uuid,template,Laya.Loader.HIERARCHY);
      screen._$child.push({_$id:"reference",_$prefab:meta.uuid,name:"引用项",x:200,y:20,width:80,height:20});
      const errors=[],root=Laya.HierarchyParser.parse(screen,null,errors);
      const view=Array.isArray(root)?root[0]:root;
      const list=view.getChildByName("物品列表");
      const reference=view.getChildByName("引用项");
      Laya.stage.addChild(view);
      list.dataSource=Array.from({length:20},(_,i)=>i);
      const first=list.getCell(0), second=list.getCell(1);
      const result={errors:errors.map(String),bound:list.cellPrefab===template,text:first?.getChildAt(0)?.text,referenceText:reference?.getChildAt(0)?.text,
        x:second?.x,width:first?.width,far:list.getCell(19)===null};
      view.destroy(true);
      return result;
    },exported);
    assert.deepEqual(actual,{errors:[],bound:true,text:"引擎模板",referenceText:"引擎模板",x:80,width:80,far:true});
    const ranking=require("../sample/排行榜-线框版.gameflow.json");
    const rankCell=ranking.pages.find(item=>item.exportName==="UIRankListCell");
    const rankRow=ranking.pages.find(item=>item.exportName==="UIRankRow");
    const part=(page,node)=>({documentId:ranking.documentId,pageId:page.id,kind:"node",nodeId:node.id});
    ranking.pages[0].nodes.push({id:"rankcopy",name:"嵌套引用",type:"container",frame:{x:0,y:0,width:710,height:96},
      prefab:{source:"",documentId:ranking.documentId,pageId:rankCell.id},instanceEdits:{additions:[],overrides:[
        {target:{path:[part(rankCell,rankCell.nodes[0]),part(rankRow,rankRow.nodes.find(n=>n.variableName==="playerLabel"))]},
          set:{text:"嵌套玩家","style.opacity":0},unset:[]}
      ]}});
    await page.evaluate(doc=>localStorage.setItem("gameflow.prototype.v1",JSON.stringify({...doc,exportDirectory:"rank"})),ranking);
    await page.reload();
    await button("工作台设置").click();
    await button("选择资源导出根目录").click();
    await button("选择预制体导出根目录").click();
    await button("完成").click();
    await page.locator(".page-caption").filter({hasText:"探索度 · 本服"}).click({button:"right"});
    await page.getByRole("menuitem",{name:"预制体同步",exact:true}).click();
    await page.waitForFunction(()=>JSON.parse(localStorage.getItem("gameflow.prototype.v1")).pages[0].prefabSync);
    const rankFiles=await page.evaluate(async()=>{
      const root=await (await (await navigator.storage.getDirectory()).getDirectoryHandle("prefabs")).getDirectoryHandle("rank");
      const records=[];
      for await (const name of root.keys()) {
        if (!name.endsWith(".lh")) continue;
        const read=async path=>JSON.parse(await (await (await root.getFileHandle(path)).getFile()).text());
        records.push({name, uuid:(await read(name+".meta")).uuid, data:await read(name)});
      }
      return records;
    });
    const rankValues=await game.evaluate(files=>{
      const templates=new Map();
      for (const file of files) {
        const prefab=new Laya.PrefabImpl(null,file.data);
        Laya.loader.cacheRes("res://"+file.uuid,prefab,Laya.Loader.HIERARCHY);
        templates.set(file.name,prefab);
      }
      const errors=[];
      const screen=templates.get("UIRankExploreLocal.lh").create(null,errors);
      const row=screen.getChildByName("本人排行 · 固定");
      const cell=templates.get("UIRankListCell.lh").create(null,errors);
      const source=templates.get("UIRankRow.lh").create(null,errors);
      const nested=screen.getChildByName("嵌套引用").getChildAt(0).getChildByName("playerLabel");
      const result={me:row.getChildByName("playerLabel").text, visible:row.getChildByName("本人底色").visible,
        cell:cell.getChildAt(0).getChildByName("playerLabel").text, source:source.getChildByName("playerLabel").text,
        nested:nested.text,alpha:nested.alpha,sourceVisible:source.getChildByName("本人底色").visible,errors:errors.map(String)};
      for (const node of [screen,cell,source]) node.destroy(true);
      return result;
    },rankFiles);
    assert.deepEqual(rankValues,{me:"我",visible:true,cell:"",source:"浮光",nested:"嵌套玩家",alpha:0,sourceVisible:false,errors:[]});
    await game.close();
    assert.deepEqual(errors,[]);
    console.log("Passed local and imported CellPrefab selection, viewport fill, horizontal layout, UUID reference export, independent disk preview and Laya runtime binding");
  } finally {
    await browser?.close();
    await new Promise(resolve => server.close(resolve));
    await vite.close();
  }
})().catch(error=>{console.error(error);process.exitCode=1;});

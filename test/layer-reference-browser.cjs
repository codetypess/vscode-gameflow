const assert = require("node:assert/strict");
const { createServer: createHttpServer } = require("node:http");
const { chromium } = require(process.env.GAMEFLOW_PLAYWRIGHT_MODULE || "playwright");

(async () => {
  const { createServer } = await import("vite");
  const vite = await createServer({
    server: { middlewareMode: true, hmr: false },
    optimizeDeps: { entries: ["index.html"], include: ["react-dom/client"] },
    logLevel: "error"
  });
  const server = createHttpServer(vite.middlewares);
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  let browser;
  try {
    browser = await chromium.launch({ channel: process.env.GAMEFLOW_BROWSER_CHANNEL || "msedge" });
    const tab = await browser.newPage({ viewport: { width: 1400, height: 900 } });
    tab.setDefaultTimeout(8000);
    const errors = [];
    tab.on("pageerror", error => errors.push(error.message));
    const key = "gameflow.prototype.v1";
    const frame = { x: 0, y: 0, width: 320, height: 240 };
    const node = (id, name, type, fields = {}) => ({ id, name, type, frame: { ...frame, width: 100, height: 100 }, ...fields });
    const board = (id, name, x, nodes = [], fields = {}) => ({ id, name, kind: "screen", frame: { ...frame, x }, nodes, ...fields });
    const fixture = {
      schemaVersion: 5, elementIdScheme: "nanoid-8", documentId: "layer-reference", title: "图层引用", requirements: [], interactions: [],
      pages: [
        board("empty001", "空画板", 0),
        board("target01", "目标画板", 400, [node("group001", "容器", "container"), node("plain001", "文本", "text"), node("locked01", "锁定容器", "container", { locked: true }), node("list0001", "列表", "list")]),
        board("source01", "本地组件", 800, [node("label001", "组件文字", "text", { text: "关联内容" })], { rootType: "UIBox" }),
        board("locked02", "锁定组件画板", 1200, [node("root0001", "组件根", "container", { locked: true })], { rootType: "UIBox", componentRootId: "root0001" })
      ]
    };
    await tab.addInitScript(({ key, fixture }) => localStorage.setItem(key, JSON.stringify(fixture)), { key, fixture });
    await tab.goto(`http://127.0.0.1:${server.address().port}`);
    const enter = id => tab.locator(`[data-page-id="${id}"] .page-caption`).dblclick();
    const layers = tab.getByRole("complementary", { name: "控件层级树" });
    const layer = id => layers.locator(`[data-layer-id="${id}"] .layer-name`);
    const menu = tab.getByRole("menu", { name: "图层右键菜单" });
    const item = menu.getByRole("menuitem", { name: "引用画布组件…", exact: true });
    const picker = tab.getByRole("dialog", { name: "引用画布组件" });
    const reference = name => picker.getByRole("button", { name });
    const nodes = id => tab.evaluate(({ key, id }) => JSON.parse(localStorage.getItem(key)).pages.find(page => page.id === id).nodes, { key, id });

    await enter("empty001");
    await layers.locator(".empty-layers").click({ button: "right" });
    assert.deepEqual(await menu.getByRole("menuitem").allTextContents(), ["粘贴Ctrl+V", "引用画布组件…", "添加节点"]);
    await item.press("Enter");
    await picker.waitFor();
    assert.equal(await tab.evaluate(() => document.activeElement?.getAttribute("aria-label")), "搜索画布组件");
    await tab.keyboard.press("Escape");
    await picker.waitFor({ state: "hidden" });
    assert.equal(await layers.evaluate(element => element === document.activeElement), true);
    assert.deepEqual(await nodes("empty001"), []);

    await layers.getByRole("button", { name: /空画板/ }).click({ button: "right" });
    await item.click();
    await reference(/本地组件/).click();
    await layers.getByRole("treeitem", { selected: true }).getByText("本地组件", { exact: true }).waitFor();
    const [instance] = await nodes("empty001");
    assert.deepEqual(instance.prefab, { source: "", documentId: fixture.documentId, pageId: "source01" });
    assert.equal(instance.parentId, undefined);
    await tab.getByRole("button", { name: /^撤销/ }).click();
    await layers.locator(".empty-layers").waitFor();
    assert.deepEqual(await nodes("empty001"), []);

    await layers.locator(".empty-layers").click({ button: "right" });
    await item.click();
    const cycleUpload = tab.waitForEvent("filechooser");
    await reference("引用其他画布…").click();
    const back = node("backref1", "返回空画板", "container", {
      prefab: { source: "current.gameflow.json", documentId: fixture.documentId, pageId: "empty001" }
    });
    const cyclic = { ...fixture, documentId: "cyclic", pages: [board("cyclic01", "回指组件", 0, [back])] };
    const file = (name, contents) => ({ name, mimeType: "application/json", buffer: Buffer.from(JSON.stringify(contents)) });
    await (await cycleUpload).setFiles([file("cyclic.gameflow.json", cyclic), file("current.gameflow.json", fixture)]);
    await reference(/回指组件/).click();
    await tab.getByRole("status").getByText("检测到循环画布引用。", { exact: true }).waitFor();
    assert.deepEqual(await nodes("empty001"), []);

    const overview = () => tab.getByRole("button", { name: "总览", exact: true }).click();
    await overview();
    await enter("target01");
    for (const id of ["locked01", "list0001"]) {
      await layer(id).click({ button: "right" });
      await item.waitFor();
      assert.equal(await item.isDisabled(), true, id);
      await tab.keyboard.press("Escape");
    }
    await layer("plain001").click({ button: "right" });
    await item.click();
    await reference(/本地组件/).click();
    await layers.getByText("本地组件", { exact: true }).waitFor();
    assert.deepEqual((await nodes("target01")).filter(entry => !entry.parentId).map(entry => entry.name), ["容器", "文本", "本地组件", "锁定容器", "列表"]);

    await layer("group001").click({ button: "right" });
    await item.click();
    const upload = tab.waitForEvent("filechooser");
    await reference("引用其他画布…").click();
    const external = { ...fixture, documentId: "external", pages: [board("external", "外部组件", 0, [], { rootType: "UIBox" })] };
    await (await upload).setFiles({ name: "external.gameflow.json", mimeType: "application/json", buffer: Buffer.from(JSON.stringify(external)) });
    await reference(/外部组件/).click();
    await layers.getByRole("treeitem", { selected: true }).getByText("外部组件", { exact: true }).waitFor();
    const child = (await nodes("target01")).find(entry => entry.prefab?.source === "external.gameflow.json");
    assert.equal(child.parentId, "group001");
    assert.equal(child.prefab.pageId, "external");

    await tab.getByRole("button", { name: "添加页面或控件", exact: true }).click();
    await tab.getByRole("button", { name: "引用画布组件…", exact: true }).click();
    await reference(/本地组件/).click();
    await layers.getByRole("treeitem", { selected: true }).getByText("本地组件", { exact: true }).waitFor();
    assert.ok((await nodes("target01")).some(entry => entry.parentId === "group001" && entry.prefab?.pageId === "source01"));

    await overview();
    await tab.getByRole("button", { name: "关闭属性面板", exact: true }).click();
    await enter("locked02");
    await layers.getByRole("button", { name: /锁定组件画板/ }).click({ button: "right" });
    await item.waitFor();
    assert.equal(await item.isDisabled(), true);
    assert.deepEqual(errors, []);
    console.log("PASS layer reference menu placement, focus, local and external insertion, target rules, undo and toolbar");
  } finally {
    await browser?.close();
    await new Promise(resolve => server.close(resolve));
    await vite.close();
  }
})().catch(error => { console.error(error); process.exitCode = 1; });

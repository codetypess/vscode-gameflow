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
    const confirm = reference("引用组件");
    const preview = picker.getByRole("region", { name: "画布预览" });
    const dimensions = async () => { const { width, height } = await picker.boundingBox(); return { width, height }; };
    const sizeKey = "gameflow.canvasReferencePicker.size.v1";
    const savedSize = () => tab.evaluate(key => JSON.parse(localStorage.getItem(key)), sizeKey);
    const search = picker.getByRole("textbox", { name: "搜索画布组件" });
    const nodes = id => tab.evaluate(({ key, id }) => JSON.parse(localStorage.getItem(key)).pages.find(page => page.id === id).nodes, { key, id });
    const dragTitle = async (dialog, dx, dy) => {
      const before = await dialog.boundingBox();
      const heading = await dialog.locator(".dialog-heading").boundingBox();
      const start = { x: heading.x + 120, y: heading.y + heading.height / 2 };
      await tab.mouse.move(start.x, start.y);
      await tab.mouse.down();
      await tab.mouse.move(start.x + dx, start.y + dy, { steps: 5 });
      await tab.mouse.up();
      assert.deepEqual(await dialog.boundingBox(), { ...before, x: before.x + dx, y: before.y + dy });
    };

    await enter("empty001");
    await layers.locator(".empty-layers").click({ button: "right" });
    assert.deepEqual(await menu.getByRole("menuitem").allTextContents(), ["粘贴Ctrl+V", "引用画布组件…", "添加节点"]);
    await item.press("Enter");
    await picker.waitFor();
    assert.equal(await tab.evaluate(() => document.activeElement?.getAttribute("aria-label")), "搜索画布组件");
    assert.deepEqual(await dimensions(), { width: 960, height: 680 });
    assert.equal(await picker.locator(".sync-resize-edge").count(), 8);
    await preview.getByText("目标画板", { exact: true }).waitFor();
    await reference(/本地组件/).click();
    await preview.getByText("关联内容", { exact: true }).waitFor();
    const previewFrame = preview.locator(".canvas-reference-preview-frame");
    const originalPreview = await previewFrame.boundingBox();
    assert.ok(Math.abs(originalPreview.width / originalPreview.height - 320 / 240) < 0.01);
    assert.deepEqual(await nodes("empty001"), [], "selecting a preview creates no reference");
    assert.equal(await tab.getByRole("button", { name: /^撤销/ }).isDisabled(), true);
    await search.fill("查无画板");
    assert.equal(await confirm.isDisabled(), true);
    await search.fill("");
    await dragTitle(picker, 60, -40);
    const handle = await picker.locator('.sync-resize-edge[data-edge="se"]').boundingBox();
    const start = { x: handle.x + handle.width / 2, y: handle.y + handle.height / 2 };
    await tab.mouse.move(start.x, start.y);
    await tab.mouse.down();
    await tab.mouse.move(start.x + 30, start.y + 20, { steps: 5 });
    await tab.mouse.up();
    const preferred = { width: 1020, height: 720 };
    assert.deepEqual(await dimensions(), preferred);
    assert.deepEqual(await savedSize(), preferred);
    const movedHandle = await picker.locator('.sync-resize-edge[data-edge="se"]').boundingBox();
    assert.deepEqual(movedHandle, { ...handle, x: handle.x + 30, y: handle.y + 20 });
    await tab.setViewportSize({ width: 520, height: 640 });
    await tab.waitForFunction(() => document.querySelector(".canvas-reference-picker").getBoundingClientRect().width === 488);
    assert.deepEqual(await dimensions(), { width: 488, height: 608 });
    const sidebarBounds = await picker.locator(".canvas-reference-sidebar").boundingBox();
    assert.ok((await preview.boundingBox()).y >= sidebarBounds.y + sidebarBounds.height);
    const narrowHeading = await picker.locator(".dialog-heading").boundingBox();
    assert.ok(narrowHeading.y >= 0 && narrowHeading.y + narrowHeading.height <= 640, "the title remains reachable after narrowing the viewport");
    assert.deepEqual(await savedSize(), preferred);
    await tab.setViewportSize({ width: 1400, height: 900 });
    await tab.waitForFunction(() => document.querySelector(".canvas-reference-picker").getBoundingClientRect().width === 1020);
    await tab.keyboard.press("Escape");
    await picker.waitFor({ state: "hidden" });
    assert.equal(await layers.evaluate(element => element === document.activeElement), true);
    assert.deepEqual(await nodes("empty001"), []);

    await tab.reload();
    await enter("empty001");
    await layers.getByRole("button", { name: /空画板/ }).click({ button: "right" });
    await item.click();
    assert.deepEqual(await dimensions(), preferred);
    await reference(/本地组件/).click();
    await confirm.click();
    await layers.getByRole("treeitem", { selected: true }).getByText("本地组件", { exact: true }).waitFor();
    const openOverrides = tab.getByRole("button", { name: "覆盖属性", exact: true });
    const overrides = tab.getByRole("dialog", { name: "覆盖属性", exact: true });
    const closeOverrides = overrides.getByRole("button", { name: "关闭覆盖属性", exact: true });
    await openOverrides.click();
    const anchored = await overrides.boundingBox();
    await dragTitle(overrides, -60, 40);
    await closeOverrides.click();
    await openOverrides.click();
    assert.deepEqual(await overrides.boundingBox(), anchored);
    await closeOverrides.click();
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
    await confirm.click();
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
    await confirm.click();
    await layers.getByText("本地组件", { exact: true }).waitFor();
    assert.deepEqual((await nodes("target01")).filter(entry => !entry.parentId).map(entry => entry.name), ["容器", "文本", "本地组件", "锁定容器", "列表"]);

    await layer("group001").click({ button: "right" });
    await item.click();
    const upload = tab.waitForEvent("filechooser");
    await reference("引用其他画布…").click();
    const mark = node("extmark1", "外部内容", "text", { text: "跨文件预览" });
    const external = { ...fixture, documentId: "external", pages: [board("external", "外部组件", 0, [mark], { rootType: "UIBox" })] };
    const externalName = "UI战斗伤害排行-战斗数据统计和排行条目长来源名称.gameflow.json";
    await (await upload).setFiles(file(externalName, external));
    await reference(/外部组件/).click();
    const source = picker.getByRole("combobox", { name: "画布引用来源" });
    assert.equal(await source.inputValue(), externalName);
    assert.equal(await source.getAttribute("title"), externalName);
    const sourceDisplay = await source.evaluate(element => {
      const { appearance, font, textOverflow, whiteSpace } = getComputedStyle(element);
      const context = document.createElement("canvas").getContext("2d");
      context.font = font;
      const tooLong = context.measureText(element.selectedOptions[0].text).width > element.clientWidth;
      return { appearance, textOverflow, whiteSpace, tooLong };
    });
    assert.deepEqual(sourceDisplay, { appearance: "auto", textOverflow: "ellipsis", whiteSpace: "nowrap", tooLong: true });
    await preview.getByText("跨文件预览", { exact: true }).waitFor();
    await confirm.click();
    await layers.getByRole("treeitem", { selected: true }).getByText("外部组件", { exact: true }).waitFor();
    const child = (await nodes("target01")).find(entry => entry.prefab?.source === externalName);
    assert.equal(child.parentId, "group001");
    assert.equal(child.prefab.pageId, "external");

    await tab.getByRole("button", { name: "添加页面或控件", exact: true }).click();
    await tab.getByRole("button", { name: "引用画布组件…", exact: true }).click();
    await reference(/本地组件/).click();
    await confirm.click();
    await layers.getByRole("treeitem", { selected: true }).getByText("本地组件", { exact: true }).waitFor();
    assert.ok((await nodes("target01")).some(entry => entry.parentId === "group001" && entry.prefab?.pageId === "source01"));

    await overview();
    await tab.getByRole("button", { name: "关闭属性面板", exact: true }).click();
    await enter("locked02");
    await layers.getByRole("button", { name: /锁定组件画板/ }).click({ button: "right" });
    await item.waitFor();
    assert.equal(await item.isDisabled(), true);
    assert.deepEqual(errors, []);
    console.log("PASS reference preview, dialog dragging and resizing, local and external insertion, focus, cycle checks and undo");
  } finally {
    await browser?.close();
    await new Promise(resolve => server.close(resolve));
    await vite.close();
  }
})().catch(error => { console.error(error); process.exitCode = 1; });

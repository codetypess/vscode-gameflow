const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { writePsdBuffer } = require("ag-psd");
const { chromium } = require(process.env.GAMEFLOW_PLAYWRIGHT_MODULE || "playwright");

const pixels = { width: 30, height: 20, data: new Uint8ClampedArray(30 * 20 * 4).fill(255) };
const pixelLayer = (name, left, top) => ({ name, left, top, imageData: pixels });
const points = value => ({ value, units: "Points" });
const layeredPsd = writePsdBuffer({ width: 320, height: 240,
  imageData: { width: 320, height: 240, data: new Uint8ClampedArray(320 * 240 * 4).fill(255) }, children: [
  pixelLayer("背景", 0, 0),
  { name: "容器", hidden: true, children: [
    pixelLayer("图标", 20, 30),
    { name: "文字", left: 60, top: 45, imageData: pixels,
      text: { text: "确认\n购买", style: { fontSize: 18, fillColor: { r: 18, g: 52, b: 86 } } } },
  ] },
  { ...pixelLayer("前景", 90, 100), blendMode: "multiply" },
  { name: "点文本", left: 33, top: 99, imageData: { width: 95, height: 24, data: new Uint8ClampedArray(95 * 24 * 4).fill(255) },
    text: { text: "测试标题", shapeType: "point", transform: [1, 0, 0, 1, 80, 120],
    bounds: { left: points(-48), top: points(-21.12), right: points(48), bottom: points(2.88) },
    style: { fontSize: 24 }, paragraphStyle: { justification: "center" } } },
  { ...pixelLayer("段落文本", 24, 152), text: { text: "段落自动换行", shapeType: "box", transform: [1.5, 0, 0, 1.5, 20, 150],
    boxBounds: [0, 0, 40, 40], style: { fontSize: 12 } } },
] });

async function run() {
  const browser = await chromium.launch({ channel: process.env.GAMEFLOW_BROWSER_CHANNEL || "msedge", headless: true });
  try {
    const page = await browser.newPage({ viewport: { width: 1400, height: 950 } });
    const pageErrors = [];
    page.on("pageerror", error => pageErrors.push(error.message));
    await page.addInitScript(() => {
      if (!localStorage.getItem("gameflow.prototype.v1")) localStorage.setItem("gameflow.prototype.v1", JSON.stringify({
        schemaVersion: 5, elementIdScheme: "nanoid-8", documentId: "psd-import-browser", title: "测试画布",
        requirements: [], interactions: [], pages: [
          { id: "existing", name: "已有页面", kind: "screen", rootType: "UIBox", frame: { x: 20, y: 10, width: 200, height: 100 }, nodes: [] },
        ],
      }));
    });
    await page.goto(process.env.GAMEFLOW_TEST_URL || "http://127.0.0.1:5191");
    const inspector = page.getByRole("status").filter({ hasText: /导入 PSD 失败|已导入/ });
    const more = page.locator(".canvas-toolbar").getByRole("button", { name: "更多", exact: true });
    const overviewMenu = page.getByRole("menu", { name: "画板右键菜单", exact: true });
    const importName = { name: "从 PSD 导入原型…", exact: true };
    const openBlankMenu = () => page.locator(".canvas-viewport").click({ button: "right", position: { x: 35, y: 150 } });
    const snapshot = () => page.evaluate(() => JSON.parse(localStorage.getItem("gameflow.prototype.v1")));
    const importFile = async (files, fromContextMenu = false) => {
      if (fromContextMenu) await openBlankMenu();
      else await more.click();
      const importItem = (fromContextMenu ? overviewMenu : page.getByRole("menu", { name: "更多", exact: true }))
        .getByRole("menuitem", importName);
      assert.equal(await importItem.isEnabled(), true);
      const chosen = page.waitForEvent("filechooser");
      await importItem.click();
      await (await chosen).setFiles(files);
    };
    await more.waitFor();
    assert.equal(await page.locator(".page-selected").count(), 0);
    const initial = await snapshot();
    await page.locator('[data-page-id="existing"] .page-caption').click({ button: "right" });
    await overviewMenu.getByRole("menuitem", { name: "进入画板编辑" }).waitFor();
    assert.equal(await overviewMenu.getByRole("menuitem", importName).count(), 0);
    await page.keyboard.press("Escape");
    await overviewMenu.waitFor({ state: "hidden" });
    await importFile([], true);
    assert.deepEqual(await snapshot(), initial);
    await importFile({ name: "bad.psd", mimeType: "application/octet-stream", buffer: Buffer.from("bad file") });
    await inspector.filter({ hasText: "导入 PSD 失败" }).waitFor();
    assert.deepEqual(await snapshot(), initial);

    await page.getByRole("button", { name: "原型资源", exact: true }).click();
    await importFile({ name: "购买.PSD", mimeType: "application/octet-stream", buffer: layeredPsd }, true);
    await inspector.filter({ hasText: "已导入 7 个图层" }).waitFor();
    await page.getByRole("button", { name: "总览", exact: true }).waitFor();
    assert.equal(await page.getByRole("button", { name: "原型资源", exact: true }).getAttribute("aria-pressed"), "true");
    const imported = (await snapshot()).pages.at(-1);
    assert.equal(imported.name, "购买");
    assert.deepEqual(imported.prototype, { x: 300, y: 0 });
    assert.deepEqual(imported.frame, { x: 215, y: 547, width: 320, height: 240 });
    assert.equal(imported.psdImportPreview, undefined);
    assert.equal(JSON.stringify(imported).includes("data:"), false);
    assert.deepEqual(imported.nodes.map(node => [node.name, node.type]), [
      ["背景", "image"], ["容器", "container"], ["图标", "image"], ["文字", "text"], ["前景", "image"],
      ["点文本", "text"], ["段落文本", "text"],
    ]);
    const [, group, icon, label, foreground, point, paragraph] = imported.nodes;
    assert.deepEqual(group.frame, { x: 20, y: 30, width: 70, height: 35 });
    assert.equal(group.hidden, true);
    assert.equal(icon.hidden, undefined);
    assert.equal(icon.parentId, group.id);
    assert.equal(label.parentId, group.id);
    assert.deepEqual(label.frame, { x: 40, y: 15, width: 30, height: 20 });
    assert.equal(label.text, "确认\n购买");
    const textLines = node => page.locator(`[data-node-id="${node.id}"] .label-content > span`);
    assert.deepEqual(await textLines(point).allTextContents(), ["测试标题"]);
    assert.deepEqual(await textLines(paragraph).allTextContents(), ["段落自", "动换行"]);
    assert.equal(label.widget.wordWrap, false);
    assert.equal(point.frame.x, 32);
    assert.equal(point.frame.width, 96);
    assert.ok(Math.abs(point.frame.y - 98.88) < .01);
    assert.equal(point.widget.valign, "middle");
    const baseline = await textLines(point).evaluate(line => {
      const node = line.closest("[data-node-id]");
      const marker = document.createElement("span");
      marker.style.display = "inline-block";
      line.append(marker);
      const bounds = node.getBoundingClientRect();
      const zoom = bounds.width / parseFloat(node.style.width);
      const offset = (marker.getBoundingClientRect().top - bounds.top) / zoom;
      marker.remove();
      return offset;
    });
    assert.ok(Math.abs(point.frame.y + baseline - 120) < 3, "point text baseline follows the PSD");
    assert.deepEqual(paragraph.frame, { x: 20, y: 150, width: 60, height: 60 });
    assert.equal(label.style.fontSize, 18);
    assert.equal(label.style.color, "#123456");
    for (const node of imported.nodes.filter(node => node.type === "image")) {
      assert.deepEqual(node.image, { builtin: "image/default" });
    }
    const image = page.locator(`[data-node-id="${foreground.id}"] [data-resource-path="builtin/image/_builtin_default.png"]`);
    await image.waitFor();
    assert.equal(await page.locator(`[data-node-id="${icon.id}"] [role="img"]`).count(), 0);
    const importedRow = page.locator(`[data-layer-id="${foreground.id}"]`);
    const overview = page.getByRole("button", { name: "总览", exact: true });
    const importedRowBackground = () => importedRow.evaluate(el => getComputedStyle(el).backgroundColor);
    await importedRow.locator(".layer-name").click();
    assert.equal(await importedRow.getAttribute("aria-selected"), "true");
    assert.equal(await importedRowBackground(), "rgb(35, 134, 54)");
    await overview.focus();
    assert.equal(await importedRowBackground(), "rgb(35, 134, 54)");
    await overview.click();
    await page.getByRole("button", { name: "撤销 (Ctrl+Z)", exact: true }).click();
    await page.locator(`[data-page-id="${imported.id}"]`).waitFor({ state: "detached" });
    assert.deepEqual(await snapshot(), initial);
    await page.getByRole("button", { name: "重做 (Ctrl+Shift+Z)", exact: true }).click();
    await page.locator(`[data-page-id="${imported.id}"]`).waitFor();
    await page.reload();
    await page.locator(`[data-page-id="${imported.id}"]`).waitFor();
    assert.deepEqual((await snapshot()).pages.at(-1), imported);

    const sample = path.join(__dirname, "../sample/星海远征 · 登录.psd");
    const original = fs.readFileSync(sample);
    await importFile(sample);
    await page.getByText("已导入", { exact: false }).first().waitFor();
    await page.getByRole("button", { name: "总览", exact: true }).waitFor();
    const real = (await snapshot()).pages.at(-1);
    assert.equal(real.name, "星海远征 · 登录");
    assert.ok(real.nodes.some(node => node.type === "container"));
    assert.ok(real.nodes.some(node => node.type === "text"));
    const images = real.nodes.filter(node => node.type === "image");
    assert.ok(images.length > 0);
    const builtinIds = new Set(require("../shared/builtin-images.json").map(image => image.id));
    assert.ok(images.every(node => builtinIds.has(node.image?.builtin)));
    assert.equal(JSON.stringify(real).includes("data:"), false);
    assert.deepEqual(fs.readFileSync(sample), original);
    assert.deepEqual(pageErrors, []);
    console.log(`PSD import passed with synthetic and real files (${real.nodes.length} sample layers).`);
    await verifyLayerPreview(browser);
  } finally {
    await browser.close();
  }
}

async function verifyLayerPreview(browser) {
  const page = await browser.newPage({ viewport: { width: 1400, height: 950 } });
  const url = process.env.GAMEFLOW_TEST_URL || "http://127.0.0.1:5191";
  const shared = "/@fs/" + path.resolve(__dirname, "../shared").replaceAll("\\", "/");
  const colors = [[255, 0, 0, 255], [0, 0, 255, 255], [0, 255, 0, 255]];
  const groups = ["英雄", "领主", "联盟"];
  const bytes = writePsdBuffer({ width: 120, height: 100, children: groups.map((name, index) => ({
    name, children: [{ name: "页签图标 (UIImage)", left: index * 30, top: 10, imageData: {
      width: 20, height: 20, data: Uint8ClampedArray.from({ length: 20 * 20 * 4 }, (_, i) => colors[index][i % 4]),
    } }],
  })) });
  try {
    await page.goto(url);
    const { doc, draft, exportInfo } = await page.evaluate(async ({ base64, shared }) => {
      const { openPsd, importPsdPrototype } = await import("/psd/io.ts");
      const { importedNodes } = await import("/psd/import-signature.ts");
      const { renderSliceExportBatch } = await import("/psd/slice-render.ts");
      const { makePsdDraft } = await import(shared + "/psd-draft.ts");
      const filename = "navigation.psd";
      const file = new File([Uint8Array.from(atob(base64), c => c.charCodeAt(0))], filename);
      const input = await importPsdPrototype(file);
      const { asset } = await openPsd(file, "readPage");
      for (const layer of asset.layers) {
        const parent = asset.layers.find(item => item.key === layer.parentKey);
        if (!layer.group && parent?.name !== "联盟") layer.config.enabled = true;
      }
      const batch = await renderSliceExportBatch(asset);
      const first = asset.layers.find(layer => !layer.group && layer.config.enabled);
      const board = { id: "navboard", name: "主导航", kind: "screen", rootType: "UIBox",
        artPsd: { source: filename, documentId: asset.documentId }, frame: { x: 0, y: 0, width: 120, height: 100 },
        nodes: importedNodes(input.layers, input.layers.map((_, i) => "layer" + String(i).padStart(3, "0"))) };
      return { doc: { schemaVersion: 5, elementIdScheme: "nanoid-8", documentId: "preview-uid",
        title: "PSD layer preview", requirements: [], interactions: [], pages: [board] }, draft: makePsdDraft(asset),
        exportInfo: { count: batch.items.length, layerId: batch.items[0].layerId, expected: first.metadata.layerId } };
    }, { shared, base64: bytes.toString("base64") });
    assert.equal(exportInfo.count, 1);
    assert.equal(exportInfo.layerId, exportInfo.expected);
    await page.addInitScript(({ doc, draft, base64 }) => {
      const source = doc.pages[0].artPsd.source;
      window.acquireVsCodeApi = () => ({ getState() {}, setState() {}, postMessage(message) {
        if (message.type === "ready") window.postMessage({ type: "init", document: doc, dirty: false, documentVersion: 1 });
        if (message.type === "pagePsd") window.postMessage({
          type: "pagePsdResult", requestId: message.requestId, name: source, source, base64, draft,
        });
        if (message.type === "workbenchSettings") window.postMessage({
          type: "workbenchSettingsResult", requestId: message.requestId, settings: {},
        });
      } });
    }, { doc, draft, base64: bytes.toString("base64") });
    await page.reload();
    const board = page.locator('[data-page-id="navboard"]');
    await board.locator(".page-caption").dblclick();
    await page.getByRole("button", { name: "原型资源", exact: true }).click();
    for (const [index, group] of groups.entries()) {
      const parent = doc.pages[0].nodes.find(node => node.name === group);
      const icon = doc.pages[0].nodes.find(node => node.parentId === parent.id);
      const pixels = board.locator(`[data-node-id="${icon.id}"] canvas[data-resource-path="unclassified/navigation_yqtb.png"]`);
      await pixels.waitFor();
      assert.deepEqual(await pixels.evaluate(node => [...node.getContext("2d").getImageData(5, 5, 1, 1).data]), colors[index]);
      const expand = page.getByRole("button", {name: `展开${group}`, exact: true});
      if (await expand.count()) await expand.click();
      await page.locator(`[data-layer-id="${icon.id}"] .layer-name`).click();
      const psdField = page.getByRole("textbox", {name: "PSD 图片", exact: true});
      assert.equal(await psdField.inputValue(), "navigation_yqtb");
      assert.equal(await psdField.getAttribute("title"), "unclassified/navigation_yqtb.png");
      assert.equal(await psdField.isEditable(), false);
      assert.equal(await page.getByRole("button", {name: "选择图片", exact: true}).isEnabled(), true);
      if (index === 0) {
        fs.mkdirSync(path.resolve(__dirname, "../dist/verification"), { recursive: true });
        await psdField.scrollIntoViewIfNeeded();
        await page.locator(".inspector").screenshot({path: path.resolve(__dirname, "../dist/verification/psd-image-field.png")});
      }
    }
    console.log("PSD layer preview follows the full hierarchy, including unchecked layers with an identical export path.");
  } finally {
    await page.close();
  }
}

run().catch(error => { console.error(error); process.exitCode = 1; });

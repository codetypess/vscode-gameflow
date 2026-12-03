const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { chromium } = require(process.env.GAMEFLOW_PLAYWRIGHT_MODULE || "playwright");

(async () => {
  const root = path.resolve(__dirname, "..");
  const document = JSON.parse(fs.readFileSync(path.join(root, "sample/star-sea-login.gameflow.json"), "utf8"));
  const pageData = document.pages.find(page => page.name === "主界面2-原型导入");
  document.pages = [pageData];
  document.interactions = [];
  const name = pageData.artPsd.source;
  const base64 = fs.readFileSync(path.join(root, "sample", name)).toString("base64");
  const sidecar = JSON.parse(fs.readFileSync(path.join(root, "sample", name.replace(/\.psd$/, ".meta.json")), "utf8"));
  const url = process.env.GAMEFLOW_TEST_URL || "http://127.0.0.1:5197";
  const browser = await chromium.launch({ channel: process.env.GAMEFLOW_BROWSER_CHANNEL || "msedge", headless: true });
  try {
    const fixture = await browser.newPage();
    await fixture.goto(url);
    const result = await fixture.evaluate(async ({ document, pageData, base64, name, sidecar, root }) => {
      const { psdTask } = await import("/psd/io.ts");
      const { applyBoundPsdSidecar } = await import("/@fs/" + root + "/shared/psd-meta.ts");
      const { makePsdDraft } = await import("/@fs/" + root + "/shared/psd-draft.ts");
      const { psdTree, prototypeTree, comparePagePsd } = await import("/@fs/" + root + "/shared/page-sync.ts");
      const bytes = Uint8Array.from(atob(base64), c => c.charCodeAt(0)).buffer;
      const asset = applyBoundPsdSidecar(await psdTask("read", bytes, name), sidecar, pageData.artPsd.documentId);
      const proto = prototypeTree(pageData), art = psdTree(document.documentId, pageData, asset, layer => "new-" + layer.key);
      const comparison = comparePagePsd(pageData, proto, art, asset);
      return { draft: makePsdDraft(asset), proto: proto.length, art: art.length,
        shared: proto.filter(node => art.some(other => other.id === node.id)).length,
        changes: comparison.changes.map(change => ({ name: art.find(node => node.id === change.id)?.name, kind: change.kind, field: change.field })) };
    }, { document, pageData, base64, name, sidecar, root: root.replaceAll("\\", "/") });
    await fixture.close();
    assert.equal(result.proto, 164);
    assert.equal(result.shared, 164, "every existing prototype control must be recognized in its bound plain PSD");
    assert.equal(result.art, 165);
    assert.deepEqual(result.changes, [{ name: "锁定队伍槽1", kind: "add", field: "exist" }], "show the actual new PSD control instead of a false whole-page addition");
    const page = await browser.newPage({ viewport: { width: 1600, height: 1000 } });
    const errors = [];
    page.on("pageerror", error => errors.push(error.message));
    await page.addInitScript(({ document, base64, name, draft }) => {
      window.psdRequests = [];
      const send = data => setTimeout(() => window.dispatchEvent(new MessageEvent("message", { data })), 0);
      window.acquireVsCodeApi = () => ({ getState() {}, setState() {}, postMessage(message) {
        if (message.type === "ready") send({ type: "init", document, documentVersion: 1, dirty: false, resourceName: "plain.gameflow.json" });
        if (message.type === "psdRenderSlice") send({ type: "psdRenderSliceResult", requestId: message.requestId, error: "测试宿主未提供 PhotoCraft" });
        if (message.type !== "pagePsd") return;
        window.psdRequests.push(message.action);
        if (message.action === "load" || message.action === "review") send({ type: "pagePsdResult", requestId: message.requestId, source: name, name, draft, base64 });
      } });
    }, { document, base64, name, draft: result.draft });
    await page.goto(url);
    await page.evaluate(() => {
      const meta = document.createElement("meta"); meta.name = "gameflow-page-psd-sync"; meta.content = "1"; document.head.append(meta);
    });
    await page.locator(".page-caption").first().click();
    await page.getByRole("button", { name: "更多", exact: true }).click();
    await page.getByRole("menuitem", { name: "PSD 同步", exact: true }).click();
    const dialog = page.getByRole("dialog", { name: "PSD 同步", exact: true });
    await dialog.getByRole("navigation").getByText("1 项差异", { exact: false }).waitFor();
    await dialog.getByRole("radiogroup", { name: "控件结构的同步方向" }).getByRole("radio", { name: "本轮跳过", exact: true }).waitFor();
    assert.match(await dialog.locator(".prefab-change-values").innerText(), /锁定队伍槽1/);
    assert(!/仅原型存在/.test(await dialog.locator(".sync-detail").innerText()));
    const left = dialog.locator(".sync-preview").first();
    const artwork = left.locator('[data-node-id="24wy9gc6"] canvas');
    await page.waitForFunction(() => {
      const node = document.querySelector('.psd-sync-main [data-node-id="24wy9gc6"]');
      return node && node.dataset.resourceStatus !== "loading";
    });
    await artwork.waitFor();
    assert(!/builtin/.test(await artwork.getAttribute("data-resource-path")), "the real imported page uses PSD artwork in the left preview");
    const tree = dialog.getByRole("navigation");
    let beforeReveal = await dialog.boundingBox();
    const count = await dialog.locator("footer > span").innerText();
    const selected = tree.locator('.layer-row[aria-selected="true"]');
    const assertRevealed = async name => {
      await selected.locator(`.layer-name[title="${name}"]`).waitFor();
      assert(await selected.evaluate(row => {
        const nav = row.closest("nav"), item = row.getBoundingClientRect(), bounds = nav.getBoundingClientRect();
        return item.top >= bounds.top + nav.clientTop - 1 && item.bottom <= bounds.top + nav.clientTop + nav.clientHeight + 1;
      }), "the selected tree row must be fully visible");
      assert.deepEqual(await dialog.boundingBox(), beforeReveal, "revealing a node keeps the dialog geometry");
      assert.equal(await dialog.locator("footer > span").innerText(), count, "navigation keeps sync choices and counts");
    };
    const clickLeft = async id => {
      const bounds = await left.locator(`[data-node-id="${id}"]`).boundingBox();
      await page.mouse.click(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2);
    };
    await tree.getByRole("button", { name: "折叠主界面", exact: true }).click();
    await clickLeft("q4g939bm");
    await assertRevealed("页签图标 (UIImage)");
    for (const name of ["主界面", "屏幕底部", "底部导航", "主导航页签 (UIRadioGroup)", "领地 (UIRadio)"])
      assert.equal(await tree.getByRole("button", { name: "折叠" + name, exact: true }).getAttribute("aria-expanded"), "true");
    await clickLeft("hvpvnm4g");
    await assertRevealed("领地图标");
    assert.equal(await tree.evaluate(nav => new Promise(resolve => {
      nav.scrollTop = 0;
      requestAnimationFrame(() => requestAnimationFrame(() => resolve(nav.scrollTop)));
    })), 0, "manual scroll stays where the user leaves it");
    await clickLeft("hvpvnm4g");
    await assertRevealed("领地图标");
    await tree.evaluate(nav => nav.scrollTo(0, 0));
    await tree.locator(".tree-root").click();
    const psdSurface = dialog.locator(".sync-preview").nth(1).locator(".sync-surface");
    const artFrame = await psdSurface.boundingBox();
    await page.mouse.click(artFrame.x + artFrame.width * 525 / 750, artFrame.y + artFrame.height * 1250 / 1334);
    await assertRevealed("页签图标 (UIImage)");
    await tree.getByRole("button", { name: "折叠领地 (UIRadio)", exact: true }).click();
    assert.equal(await tree.getByRole("button", { name: "展开领地 (UIRadio)", exact: true }).getAttribute("aria-expanded"), "false", "manual collapse is preserved until another preview click");
    await page.mouse.click(artFrame.x + artFrame.width * 525 / 750, artFrame.y + artFrame.height * 1250 / 1334);
    await assertRevealed("页签图标 (UIImage)");
    if (process.env.GAMEFLOW_SYNC_TEST_SCREENSHOT) await dialog.screenshot({ path: process.env.GAMEFLOW_SYNC_TEST_SCREENSHOT });
    await page.setViewportSize({ width: 420, height: 760 });
    beforeReveal = await dialog.boundingBox();
    await tree.evaluate(nav => { nav.scrollTop = 0; });
    await tree.locator(".tree-root").click();
    await clickLeft("hvpvnm4g");
    await assertRevealed("领地图标");
    assert.equal(await dialog.locator(".sync-main").evaluate(element => element.scrollTop), 0, "only the tree scrolls to reveal the node");
    const widthKey = "gameflow.pagePsdSync.treeWidth";
    const divider = dialog.getByRole("separator", { name: "调整节点树宽度", exact: true });
    assert.equal(await divider.isVisible(), false, "stacked layout hides the column resize handle");
    await page.setViewportSize({ width: 1600, height: 1000 });
    const settle = () => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    const treeWidth = async () => (await tree.boundingBox()).width;
    const dragWidth = async delta => {
      const bounds = await divider.boundingBox();
      const start = { x: bounds.x + bounds.width / 2, y: bounds.y + bounds.height / 2 };
      await page.mouse.move(start.x, start.y); await page.mouse.down();
      await page.mouse.move(start.x + delta, start.y + 25, { steps: 5 }); await page.mouse.up();
      await settle();
    };
    await settle();
    const outer = await dialog.boundingBox(), detail = await dialog.locator(".sync-detail").boundingBox();
    const initialWidth = await treeWidth();
    assert.equal(await divider.evaluate(element => getComputedStyle(element).cursor), "col-resize");
    await dragWidth(80);
    const wider = await treeWidth();
    assert(Math.abs(wider - initialWidth - 80) <= 1, "tree width follows pointer movement");
    assert.deepEqual(await dialog.boundingBox(), outer, "column resize does not resize the dialog");
    assert.deepEqual(await dialog.locator(".sync-detail").boundingBox(), detail, "column resize leaves the details column in place");
    assert.equal(Number(await page.evaluate(key => localStorage.getItem(key), widthKey)), wider, "width is saved immediately on release");
    await dragWidth(-40);
    const preferredWidth = await treeWidth();
    assert.equal(preferredWidth, wider - 40);
    await dialog.getByRole("button", { name: "关闭同步窗", exact: true }).click();
    const openSync = async () => {
      await page.getByRole("button", { name: "更多", exact: true }).click();
      await page.getByRole("menuitem", { name: "PSD 同步", exact: true }).click();
      await dialog.getByRole("navigation").getByText("1 项差异", { exact: false }).waitFor();
      await settle();
    };
    await openSync();
    assert.equal(await treeWidth(), preferredWidth, "reopening restores the saved width");
    await page.reload();
    await page.evaluate(() => {
      const meta = document.createElement("meta"); meta.name = "gameflow-page-psd-sync"; meta.content = "1"; document.head.append(meta);
    });
    await page.locator(".page-caption").first().click();
    await openSync();
    assert.equal(await treeWidth(), preferredWidth, "reloading restores the saved width");
    await page.setViewportSize({ width: 1000, height: 1000 }); await settle();
    assert((await dialog.locator(".sync-main").boundingBox()).width >= 479, "constrained dialog keeps room for both previews");
    assert((await treeWidth()) < preferredWidth);
    await page.setViewportSize({ width: 420, height: 760 }); await settle();
    assert.equal(await divider.isVisible(), false);
    await page.setViewportSize({ width: 1600, height: 1000 }); await settle();
    assert.equal(await treeWidth(), preferredWidth, "temporary viewport limits do not overwrite the preference");
    await dragWidth(-1000);
    assert.equal(await treeWidth(), 190, "dragging clamps to the minimum width");
    await divider.press("ArrowRight");
    assert.equal(await treeWidth(), 198, "keyboard resizing moves by 8px");
    await dragWidth(1000);
    assert(Math.abs((await treeWidth()) - Number(await divider.getAttribute("aria-valuemax"))) < 1, "dragging clamps to the available maximum");
    await divider.press("Home");
    assert.equal(await treeWidth(), 190);
    await divider.press("End");
    assert(Math.abs((await treeWidth()) - Number(await divider.getAttribute("aria-valuemax"))) < 1);
    assert((await dialog.locator(".sync-main").boundingBox()).width >= 479);
    await divider.press("Home");
    assert.equal(await treeWidth(), 190);
    await dialog.getByRole("button", { name: "关闭同步窗", exact: true }).click();
    await page.evaluate(key => localStorage.setItem(key, "invalid-width"), widthKey);
    await openSync();
    assert(Math.abs((await treeWidth()) - initialWidth) <= 1, "invalid saved width uses the default");
    await dialog.getByRole("button", { name: "关闭同步窗", exact: true }).click();
    await page.evaluate(key => {
      const get = Storage.prototype.getItem, set = Storage.prototype.setItem;
      window.restoreTreeStorage = () => { Storage.prototype.getItem = get; Storage.prototype.setItem = set; };
      Storage.prototype.getItem = function (name) {
        if (name === key) throw new Error("Storage unavailable");
        return get.call(this, name);
      };
      Storage.prototype.setItem = function (name, value) {
        if (name === key) throw new Error("Storage unavailable");
        return set.call(this, name, value);
      };
    }, widthKey);
    await openSync();
    assert(Math.abs((await treeWidth()) - initialWidth) <= 1);
    await dragWidth(32);
    assert(Math.abs((await treeWidth()) - initialWidth - 32) <= 1, "unavailable storage still permits resizing");
    await dialog.getByRole("button", { name: "关闭同步窗", exact: true }).click();
    await page.evaluate(() => window.restoreTreeStorage());
    assert.equal(await page.evaluate(() => window.psdRequests.some(action => action === "syncCopy")), false);
    assert.deepEqual(errors, []);
    console.log("PASS real imported PSD: matching, preview navigation, draggable tree width, local persistence, viewport limits, keyboard resize and read-only cancellation");
  } finally { await browser.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });

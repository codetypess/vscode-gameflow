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
    if (process.env.GAMEFLOW_SYNC_TEST_SCREENSHOT) await dialog.screenshot({ path: process.env.GAMEFLOW_SYNC_TEST_SCREENSHOT });
    await dialog.getByRole("button", { name: "关闭同步窗", exact: true }).click();
    assert.equal(await page.evaluate(() => window.psdRequests.some(action => action === "syncCopy")), false);
    assert.deepEqual(errors, []);
    console.log("PASS real imported PSD: all 164 controls matched, actual added control identified, assembled preview and read-only cancellation");
  } finally { await browser.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });

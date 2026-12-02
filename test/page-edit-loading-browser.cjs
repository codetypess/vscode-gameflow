const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { writePsdBuffer } = require("ag-psd");
const { chromium } = require(process.env.GAMEFLOW_PLAYWRIGHT_MODULE || "playwright");

const url = process.env.GAMEFLOW_TEST_URL || "http://127.0.0.1:5199";
const root = path.resolve(__dirname, "..");
const output = path.join(root, "dist/verification/page-edit-loading");
const name = "loading.psd";
const bytes = writePsdBuffer({ width: 320, height: 480, children: [{ name: "图片 (UIImage)", left: 20, top: 30,
  imageData: { width: 80, height: 80, data: Uint8ClampedArray.from({ length: 80 * 80 * 4 }, (_, i) => [210, 40, 80, 255][i % 4]) },
}] });

(async () => {
  const browser = await chromium.launch({ channel: process.env.GAMEFLOW_BROWSER_CHANNEL || "msedge", headless: true });
  fs.mkdirSync(output, { recursive: true });
  try {
    const setup = await browser.newPage();
    await setup.goto(url);
    const fixture = await setup.evaluate(async ({ base64, name, root }) => {
      const { importPsdPrototype, openPsd } = await import("/psd/io.ts");
      const { importedNodes } = await import("/psd/import-signature.ts");
      const { makePsdDraft } = await import("/@fs/" + root + "/shared/psd-draft.ts");
      const file = new File([Uint8Array.from(atob(base64), c => c.charCodeAt(0))], name);
      const input = await importPsdPrototype(file);
      const { asset } = await openPsd(file, "readPage");
      const board = { id: "loadpage", name: "加载测试", rootType: "UIStack", kind: "screen",
        frame: { x: 0, y: 0, width: 320, height: 480 }, artPsd: { source: name, documentId: asset.documentId },
        nodes: importedNodes(input.layers, input.layers.map((_, i) => "image00" + i)) };
      const plain = { id: "plainpag", name: "普通页面", rootType: "UIStack", kind: "screen",
        frame: { x: 400, y: 0, width: 320, height: 480 }, nodes: [] };
      return { draft: makePsdDraft(asset), document: { schemaVersion: 5, elementIdScheme: "nanoid-8", documentId: "loadtest",
        title: "PSD loading", requirements: [], interactions: [], pages: [board, plain] } };
    }, { base64: bytes.toString("base64"), name, root: root.replaceAll("\\", "/") });
    await setup.close();

    for (const stat of [false, true]) {
      const page = await browser.newPage({ viewport: { width: 1400, height: 900 } });
      const errors = [];
      page.on("pageerror", error => errors.push(error.message));
      if (stat) await page.route(url + "/", async route => {
        const response = await route.fetch();
        await route.fulfill({ response, body: (await response.text()).replace("<head>", '<head><meta name="gameflow-psd-preview-stat" content="1">') });
      });
      await page.addInitScript(({ fixture, base64, name }) => {
        const send = data => window.postMessage(data);
        window.pendingLoads = [];
        window.edits = [];
        window.holdImages = false;
        window.heldImages = [];
        const NativeImage = window.Image;
        window.Image = class extends NativeImage {
          constructor(...args) {
            super(...args);
            this.addEventListener("load", event => {
              if (window.holdImages) { event.stopImmediatePropagation(); window.heldImages.push(this); }
            });
          }
        };
        window.releaseImages = (fail = false) => {
          window.holdImages = false;
          for (const image of window.heldImages.splice(0)) image.dispatchEvent(new Event(fail ? "error" : "load"));
        };
        window.releasePsd = (error, atlasName) => {
          for (const request of window.pendingLoads.splice(0)) send({ type: "pagePsdResult", requestId: request.requestId,
            ...(error ? { error } : { source: name, name, base64, draft: { ...fixture.draft, ...(atlasName && { atlasName }) } }) });
        };
        window.acquireVsCodeApi = () => ({ getState() {}, setState() {}, postMessage(message) {
          if (message.type === "ready") send({ type: "init", document: fixture.document, documentVersion: 1, dirty: false });
          if (message.type === "edit") window.edits.push(message);
          if (message.type === "pagePsd") {
            if (message.action === "stat") send({ type: "pagePsdResult", requestId: message.requestId, fileStamp: "fixture-1" });
            else window.pendingLoads.push(message);
          }
          if (message.type === "pagePreviewCache") send({ type: "pagePreviewCacheResult", requestId: message.requestId });
          if (message.type === "workbenchSettings") send({ type: "workbenchSettingsResult", requestId: message.requestId, settings: {} });
        } });
      }, { fixture, base64: bytes.toString("base64"), name });
      await page.goto(url);
      const board = page.locator('[data-page-id="loadpage"]');
      const loading = board.getByRole("status", { name: "正在加载画板", exact: true });
      await board.locator(".page-caption").dblclick();
      await page.waitForFunction(() => window.pendingLoads.length > 0);
      await loading.waitFor({ timeout: 2500 });
      const covered = await loading.evaluate(el => {
        const r = el.getBoundingClientRect(), b = el.closest("article").getBoundingClientRect();
        return { width: r.width, height: r.height, boardWidth: b.width, boardHeight: b.height,
          hit: el.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2)), background: getComputedStyle(el).backgroundColor };
      });
      assert.equal(covered.width, covered.boardWidth);
      assert.equal(covered.height, covered.boardHeight);
      assert.equal(covered.hit, true, "loading intercepts interaction with the unfinished canvas");
      assert.notEqual(covered.background, "rgba(0, 0, 0, 0)");
      await loading.dblclick();
      assert.equal(await page.locator(".selection-box").count(), 0);
      await page.screenshot({ path: path.join(output, `loading-${stat}.png`) });

      // Reading the PSD is only the first phase: generated layer images still need to load.
      await page.evaluate(() => { window.holdImages = true; window.releasePsd(); });
      await page.waitForFunction(() => window.heldImages.length > 0);
      await board.locator('[data-resource-status="loading"]').first().waitFor();
      assert.equal(await loading.isVisible(), true, "the mask stays through layer-image generation");
      await page.evaluate(() => window.releaseImages());
      await loading.waitFor({ state: "hidden" });
      const pixels = board.locator('.node-image canvas[data-resource-path^="unclassified/"]');
      await pixels.waitFor();
      assert.deepEqual(await pixels.evaluate(el => [...el.getContext("2d").getImageData(10, 10, 1, 1).data]), [210, 40, 80, 255]);
      await page.screenshot({ path: path.join(output, `ready-${stat}.png`) });
      await page.getByRole("button", { name: "总览", exact: true }).click();
      await board.locator(".page-caption").dblclick();
      assert.equal(await loading.isVisible(), false, "ready assets do not show a new loading screen");

      // Invalidation must show loading again, and leaving the page must clean it up.
      await page.evaluate(documentId => window.postMessage({ type: "pagePsdChanged", documentId }), fixture.draft.documentId);
      await loading.waitFor();
      await page.getByRole("button", { name: "切换原型图：加载测试", exact: true }).click();
      await page.getByRole("menuitem", { name: "普通页面", exact: true }).click();
      assert.equal(await page.getByRole("status", { name: "正在加载画板", exact: true }).count(), 0);
      await page.getByRole("button", { name: "切换原型图：普通页面", exact: true }).click();
      await page.getByRole("menuitem", { name: "加载测试", exact: true }).click();
      await loading.waitFor();
      await page.evaluate(() => window.releasePsd("PSD 文件不可用"));
      await loading.waitFor({ state: "hidden" });
      assert.equal(await board.locator(".node-image").isVisible(), true, "failed reads return to the existing prototype fallback");

      await page.evaluate(documentId => window.postMessage({ type: "pagePsdChanged", documentId }), fixture.draft.documentId);
      await loading.waitFor();
      await page.waitForFunction(() => window.pendingLoads.length > 0);
      await page.evaluate(() => { window.holdImages = true; window.releasePsd(undefined, "failed_image"); });
      await page.waitForFunction(() => window.heldImages.length > 0);
      assert.equal(await loading.isVisible(), true);
      await page.evaluate(() => window.releaseImages(true));
      await loading.waitFor({ state: "hidden" });
      await board.locator("[data-preview-fallback-error]").waitFor();
      assert.deepEqual(await page.evaluate(() => window.edits), [], "presentation loading never writes the document");
      assert.deepEqual(errors, []);
      await page.close();
    }
    console.log("PASS PSD read, layer-image generation, stat/deferred, cached entry, invalidation, navigation and failure loading states");
  } finally { await browser.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });

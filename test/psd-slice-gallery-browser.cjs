const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const { chromium } = require(process.env.GAMEFLOW_PLAYWRIGHT_MODULE || "playwright");

(async () => {
  const { createServer } = await import("vite");
  const server = await createServer({ server: { host: "127.0.0.1", port: 0, hmr: false }, optimizeDeps: { include: ["react", "react-dom/client", "ag-psd", "pinyin-pro"] }, logLevel: "error" });
  const root = path.resolve(__dirname, "..").replaceAll("\\", "/");
  const output = path.resolve(__dirname, "../dist/verification/psd-slice-gallery");
  let browser;
  try {
    await server.listen();
    browser = await chromium.launch({ channel: process.env.GAMEFLOW_BROWSER_CHANNEL || "msedge", headless: true });
    const page = await browser.newPage({ viewport: { width: 1600, height: 1000 } });
    page.setDefaultTimeout(10000);
    const errors = [];
    page.on("pageerror", error => { errors.push(error.message); console.error(error.message); });
    await page.goto(server.resolvedUrls.local[0] + "@fs/" + root + "/test/psd-slice-gallery-browser.html");
    await page.waitForFunction(() => window.galleryReady);
    await page.evaluate(() => {
      const image = (width, height, color) => {
        const c = document.createElement("canvas"); c.width = width; c.height = height;
        c.getContext("2d").fillStyle = color; c.getContext("2d").fillRect(0, 0, width, height); return c.toDataURL();
      };
      const layer = (key, name, width, height, config = {}) => ({ key, nativeId: key + 1, parentKey: null, name, group: false,
        left: 20 + key * 20, top: 20, width, height, hidden: false, identityOrigin: "embedded",
        metadata: { namespace: "com.codetypes.gameflow", version: 1, documentId: "gallery-fixture", layerId: "layer00" + key },
        config: { enabled: true, name, nineGrid: null, ...config }, image: image(width, height, key === 2 ? "lime" : "red") });
      const asset = { name: "gallery.psd", documentId: "gallery-fixture", sourceHash: "a".repeat(64), hasEmbeddedIdentity: true,
        width: 640, height: 480, preview: image(640, 480, "#26364a"), layers: [
          layer(0, "未标记", 6, 4, { enabled: false }),
          layer(1, "裁剪留白", 6, 4, { variableName: "padded", region: { x: -1, y: -1, width: 8, height: 6 } }),
          layer(2, "九宫格", 30, 24, { variableName: "grid", nineGrid: { top: 1, right: 1, bottom: 1, left: 1, repeat: false } }),
          layer(3, "重复输出", 6, 4, { variableName: "padded" }),
          { ...layer(4, "合成图片", 8, 6, { variableName: "group", composite: true }), group: true, image: undefined },
          { ...layer(5, "组内图层", 8, 6), parentKey: 4 },
        ] };
      window.fixtureAsset = asset; window.failRender = false; window.renderCount = 0;
      window.renderFixture = async () => {
        window.renderCount++;
        if (window.holdRender) await new Promise(resolve => { window.releaseRender = resolve; });
        if (window.failRender) throw new Error("固定渲染失败");
        const c = document.createElement("canvas"); c.width = 640; c.height = 480;
        const ctx = c.getContext("2d"); ctx.fillStyle = "blue"; ctx.fillRect(12, 12, 8, 6);
        return c.toDataURL();
      };
      window.mountGallery(asset);
    });
    const button = name => page.getByRole("button", { name, exact: true });
    const canvas = page.getByRole("region", { name: "PSD 画布", exact: true });
    const gallery = page.getByRole("list", { name: "切图散图", exact: true });
    const settle = () => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    const ready = () => page.waitForFunction(() => document.querySelector('.psd-slice-gallery[aria-busy="false"] canvas'));
    const position = () => page.locator(".psd-slice-canvas > .psd-page-preview").evaluate(element => element.getAttribute("style"));
    await button("整图").waitFor();
    assert.equal(await button("整图").getAttribute("aria-pressed"), "true");
    await button("PSD 放大").click(); await settle();
    const compositeCamera = await position();
    await button("散图").click(); await ready();
    assert.equal(await button("整图").getAttribute("aria-pressed"), "false");
    assert.equal(await button("散图").getAttribute("aria-pressed"), "true");
    assert.ok(await button("直选模式").isDisabled());
    assert.equal(await gallery.getByRole("listitem").count(), 3, "only marked unique outputs, including the composite owner");
    const pixelCheck = await page.evaluate(async () => {
      const batch = await window.exportGallery();
      const results = [];
      for (const item of batch.items) {
        const name = "切图：" + item.name;
        const c = Array.from(document.querySelectorAll(".psd-gallery-item")).find(button => button.getAttribute("aria-label") === name).querySelector("canvas");
        const image = new Image(); image.src = "data:image/png;base64," + item.base64; await image.decode();
        const exported = document.createElement("canvas"); exported.width = image.width; exported.height = image.height;
        exported.getContext("2d").drawImage(image, 0, 0);
        results.push({ name: item.name, width: c.width, height: c.height,
          same: c.toDataURL() === exported.toDataURL(), corner: [...c.getContext("2d").getImageData(0, 0, 1, 1).data] });
      }
      return results;
    });
    assert.ok(pixelCheck.every(item => item.same), "gallery pixels exactly match the encoded export");
    assert.deepEqual(pixelCheck.find(item => item.name.endsWith("padded")).corner, [0, 0, 0, 0]);
    assert.deepEqual(pixelCheck.map(item => [item.width, item.height]), [[8, 6], [10, 10], [8, 6]]);
    await button("切图：gallery_padded").click();
    await page.locator('.psd-tree-row[data-layer-key="1"][aria-selected="true"]').waitFor();
    assert.equal(await button("切图：gallery_padded").getAttribute("aria-pressed"), "true");
    const selectedArea = await button("切图：gallery_padded").locator("canvas").evaluate(element => {
      const style = getComputedStyle(element), actual = element.getBoundingClientRect(), preview = element.parentElement.getBoundingClientRect();
      return { outline: style.outlineStyle, color: style.outlineColor, width: style.outlineWidth, pixels: [element.width, element.height], actual: actual.width, preview: preview.width };
    });
    assert.equal(selectedArea.outline, "dashed");
    assert.equal(selectedArea.color, "rgb(204, 167, 0)");
    assert.equal(selectedArea.width, "1px");
    assert.deepEqual(selectedArea.pixels, [8, 6], "selection bounds include the transparent export padding");
    assert.ok(selectedArea.actual < selectedArea.preview, "the outline follows the exported canvas, not the thumbnail area");
    assert.equal(await page.evaluate(() => window.galleryChanges), 0, "view and selection leave the document clean");
    await page.locator('.psd-tree-row[data-layer-key="3"] .psd-tree-label').click();
    assert.equal(await button("切图：gallery_padded").getAttribute("aria-pressed"), "true", "a duplicate path highlights its exported output");
    await button("PSD 放大").click(); await settle();
    const sliceCamera = await position();
    await button("整图").click(); await settle();
    assert.equal(await position(), compositeCamera, "composite camera is restored");
    await button("散图").click(); await ready(); await settle();
    assert.equal(await position(), sliceCamera, "gallery camera is restored");
    await page.locator('.psd-tree-row[data-layer-key="1"] .psd-tree-label').click();
    const variable = page.getByRole("textbox", { name: "变量名称", exact: true });
    await variable.fill("renamed"); await variable.press("Tab");
    await button("切图：gallery_renamed").waitFor(); await ready();
    assert.equal(await page.evaluate(() => window.galleryChanges), 1);
    assert.equal(await gallery.getByRole("listitem").count(), 4, "renaming makes the formerly duplicate output distinct");
    await page.evaluate(() => window.updateGalleryAsset(asset => ({ ...asset, layers: asset.layers.map(layer => ({ ...layer, config: { ...layer.config, enabled: false } })) })));
    await gallery.getByText("尚未标记切图", { exact: true }).waitFor();
    // A different source fails once, then succeeds through the visible retry action.
    await page.evaluate(() => { window.failRender = true; window.updateGalleryAsset({ ...window.fixtureAsset, sourceHash: "b".repeat(64) }); });
    await button("整图").waitFor(); await settle();
    assert.equal(await button("整图").getAttribute("aria-pressed"), "true", "a new source defaults to composite");
    await button("散图").click();
    await gallery.getByText("固定渲染失败", { exact: true }).waitFor();
    await page.evaluate(() => { window.failRender = false; });
    await button("重新生成切图").click(); await ready();
    assert.equal(await gallery.getByText("固定渲染失败", { exact: true }).count(), 0);
    // Finish an obsolete render after switching the source; it cannot repopulate the gallery.
    await page.evaluate(() => { window.holdRender = true; window.updateGalleryAsset({ ...window.fixtureAsset, sourceHash: "c".repeat(64) }); });
    await settle(); await button("散图").click();
    await page.waitForFunction(() => !!window.releaseRender);
    await page.evaluate(() => {
      window.updateGalleryAsset({ ...window.fixtureAsset, name: "empty.psd", sourceHash: "d".repeat(64), layers: [] });
      window.holdRender = false; window.releaseRender();
    });
    await settle(); await button("散图").click();
    await gallery.getByText("尚未标记切图", { exact: true }).waitFor();
    assert.equal(await gallery.getByRole("listitem").count(), 0);
    // Restore the fixture for visual and narrow-toolbar checks.
    await page.evaluate(() => window.updateGalleryAsset(window.fixtureAsset));
    await settle(); await button("散图").click(); await ready();
    await button("PSD 适应窗口").click(); await settle();
    fs.mkdirSync(output, { recursive: true });
    await page.screenshot({ path: path.join(output, "gallery.png") });
    await page.setViewportSize({ width: 360, height: 760 }); await settle();
    const bounds = await page.getByRole("toolbar", { name: "PSD 切图工具栏" }).boundingBox();
    assert.ok(bounds.x >= 0 && bounds.x + bounds.width <= 360);
    assert.deepEqual(await page.getByRole("toolbar", { name: "PSD 切图工具栏" }).getByRole("button").evaluateAll(buttons => buttons.map(button => button.getAttribute("aria-label"))), ["直选模式", "虚线框", "整图", "散图", "导出", "在文件管理器中打开"]);
    await page.screenshot({ path: path.join(output, "narrow.png") });
    if (process.env.GAMEFLOW_PHOTOCRAFT_CLI) {
      const temporary = fs.mkdtempSync(path.join(os.tmpdir(), "gameflow-gallery-renderer-"));
      try {
        const renderer = path.join(temporary, "renderer.cjs");
        await require("esbuild").build({ entryPoints: [path.join(root, "src/photocraft-render.ts")], bundle: true, platform: "node", outfile: renderer });
        const { renderPhotoCraft } = require(renderer);
        const bytes = fs.readFileSync(path.join(root, "sample/主界面2-原型导入.psd"));
        const meta = JSON.parse(fs.readFileSync(path.join(root, "sample/主界面2-原型导入.meta.json"), "utf8"));
        await page.exposeFunction("renderRealGallery", (keys, type) => renderPhotoCraft(bytes, keys, process.env.GAMEFLOW_PHOTOCRAFT_CLI, type === "psdRenderVisibility" ? "visibility" : "slice"));
        await page.setViewportSize({ width: 1800, height: 1100 });
        const actual = await page.evaluate(async ({ base64, meta, root }) => {
          const { psdTask } = await import("/psd/io.ts");
          const { applySidecar } = await import("/@fs/" + root + "/shared/psd-meta.ts");
          const { sliceExportLayers } = await import("/@fs/" + root + "/shared/psd-export.ts");
          const bytes = Uint8Array.from(atob(base64), c => c.charCodeAt(0)).buffer;
          const asset = applySidecar(await psdTask("read", bytes, "主界面2-原型导入.psd"), meta);
          window.renderFixture = request => window.renderRealGallery(request.keys, request.type);
          window.mountGallery(asset);
          return { count: sliceExportLayers(asset).length, key: asset.layers.find(layer => layer.nativeId === 710).key };
        }, { base64: bytes.toString("base64"), meta, root });
        await settle(); await button("散图").click(); await ready();
        assert.equal(await gallery.locator("canvas").count(), actual.count);
        await button("PSD 适应窗口").click(); await settle();
        await page.locator(`.psd-gallery-item[data-slice-key="${actual.key}"]`).click();
        await page.screenshot({ path: path.join(output, "main-interface-selected.png") });
        const identical = await page.evaluate(async () => {
          const batch = await window.exportGallery();
          for (const item of batch.items) {
            const c = Array.from(document.querySelectorAll(".psd-gallery-item")).find(button => button.getAttribute("aria-label") === "切图：" + item.name).querySelector("canvas");
            const image = new Image(); image.src = "data:image/png;base64," + item.base64; await image.decode();
            const exported = document.createElement("canvas"); exported.width = image.width; exported.height = image.height;
            exported.getContext("2d").drawImage(image, 0, 0);
            if (c.toDataURL() !== exported.toDataURL()) return false;
          }
          return true;
        });
        assert.ok(identical, "the actual PSD gallery matches all exported PNG pixels");
        assert.deepEqual(fs.readFileSync(path.join(root, "sample/主界面2-原型导入.psd")), bytes);
        console.log(`PASS actual main-interface PSD: ${actual.count} final slice images match exported PNG pixels, using the installed CLI`);
      } finally { fs.rmSync(temporary, { recursive: true, force: true }); }
    }
    assert.deepEqual(errors, []);
    console.log("PASS PSD gallery: export pixels, crop/padding, nine-grid compaction, deduplication, group rendering, selection, clean view changes, cameras, edits, empty state, retry, stale result and 360px toolbar");
  } finally {
    await browser?.close(); await server.close();
  }
})().catch(error => { console.error(error); process.exitCode = 1; });

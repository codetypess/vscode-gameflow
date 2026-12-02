const assert = require("node:assert/strict");
const { readFile } = require("node:fs/promises");
const { chromium } = require(process.env.GAMEFLOW_PLAYWRIGHT_MODULE || "playwright");

const documentKey = "gameflow.prototype.v1";
const fixture = {
  schemaVersion: 5, elementIdScheme: "nanoid-8", documentId: "foreground-check", title: "Foreground", requirements: [], interactions: [],
  pages: [{
    id: "screen01", name: "Screen", kind: "screen", rootType: "UIStack", background: "#284a70",
    prototype: { x: 0, y: 0, designSize: { width: 320, height: 440 } },
    frame: { x: 32, y: 56, width: 240, height: 300 },
    nodes: [{ id: "target01", name: "Target", type: "rectangle", frame: { x: 70, y: 95, width: 42, height: 30 } }]
  }, {
    id: "screen02", name: "Scene", kind: "screen", rootType: "UIScene", frame: { x: 420, y: 0, width: 180, height: 240 },
    prototype: { x: 420, y: 0, designSize: { width: 180, height: 240 } }, nodes: []
  }, {
    id: "box00001", name: "Component", kind: "screen", rootType: "UIBox", frame: { x: 420, y: 320, width: 180, height: 120 }, nodes: []
  }]
};

(async () => {
  const browser = await chromium.launch({ channel: process.env.GAMEFLOW_BROWSER_CHANNEL || "msedge" });
  try {
    const page = await browser.newPage({ viewport: { width: 1400, height: 900 } });
    const errors = [];
    page.on("pageerror", error => errors.push(error.message));
    await page.addInitScript(({ key, fixture }) => {
      if (!localStorage.getItem(key)) localStorage.setItem(key, JSON.stringify(fixture));
    }, { key: documentKey, fixture });
    await page.goto(process.env.GAMEFLOW_TEST_URL || "http://127.0.0.1:5199");
    const screen = page.locator('[data-page-id="screen01"]');
    const overlays = page.locator(".prototype-foreground");
    const overlay = screen.locator(".prototype-foreground");
    const setting = page.getByLabel("默认前景图", { exact: true });
    const open = () => page.getByRole("button", { name: "工作台设置", exact: true }).click();
    const finish = () => page.getByRole("button", { name: "完成", exact: true }).click();
    const choose = async files => {
      const pending = page.waitForEvent("filechooser");
      await page.getByRole("button", { name: "选择默认前景图" }).click();
      await (await pending).setFiles(files);
    };
    const png = async (name, color) => ({ name, mimeType: "image/png", buffer: Buffer.from(await page.evaluate(color => {
      const canvas = document.createElement("canvas");
      canvas.width = canvas.height = 10;
      const ctx = canvas.getContext("2d");
      ctx.fillStyle = color;
      ctx.fillRect(0, 0, 5, 10);
      return canvas.toDataURL().split(",")[1];
    }, color), "base64") });
    await screen.locator('[data-preview-ready="true"]').waitFor();
    assert.equal(await overlays.count(), 0);
    await open();
    await choose(await png("Foreground.png", "#f22020"));
    await page.waitForFunction(() => document.querySelector("#workbench-foreground-image").value === "Foreground.png");
    await choose([]);
    assert.equal(await setting.inputValue(), "Foreground.png");
    await choose({ name: "Invalid.png", mimeType: "image/png", buffer: Buffer.from("invalid") });
    await page.getByRole("alert").filter({ hasText: "前景图无法解码" }).waitFor();
    assert.equal(await setting.inputValue(), "Foreground.png");
    await finish();
    const preview = screen.locator('.page-preview-image[data-preview-ready="true"]');
    await preview.waitFor();
    assert.deepEqual(await preview.boundingBox(), await screen.locator(".prototype-frame").boundingBox());
    const previewPixel = () => preview.locator("canvas, img").evaluate(image => {
      const canvas = document.createElement("canvas");
      const ctx = canvas.getContext("2d");
      ctx.drawImage(image, 0, 0);
      return [...ctx.getImageData(3, 3, 1, 1).data];
    });
    assert.deepEqual(await previewPixel(), [242, 32, 32, 255]);
    const previousBitmap = await preview.locator("canvas, img").elementHandle();
    await page.evaluate(() => {
      const image = JSON.parse(localStorage.getItem("gameflow.foregroundImage"));
      image.mtime += 1000;
      localStorage.setItem("gameflow.foregroundImage", JSON.stringify(image));
      window.dispatchEvent(new MessageEvent("message", { data: { type: "workbenchSettingsResult", settings: { foregroundImage: image } } }));
    });
    await page.waitForFunction(previous => {
      const next = document.querySelector('[data-page-id="screen01"] .page-preview-image[data-preview-ready="true"] :is(canvas, img)');
      return next && next !== previous;
    }, previousBitmap);
    await previousBitmap.dispose();
    assert.deepEqual(await previewPixel(), [242, 32, 32, 255]);
    assert.equal(await page.locator('[data-page-id="box00001"] .prototype-foreground').count(), 0);
    const assertAlignment = async () => {
      assert.deepEqual(await overlay.boundingBox(), await screen.locator(".prototype-frame").boundingBox());
      assert.equal(await overlay.evaluate(el => getComputedStyle(el).pointerEvents), "none");
    };
    await screen.click({ button: "right" });
    const [download] = await Promise.all([
      page.waitForEvent("download", { timeout: 8000 }),
      page.getByRole("menuitem", { name: "另存为 PNG 快照…" }).click()
    ]);
    const exported = await readFile(await download.path());
    assert.deepEqual([exported.readUInt32BE(16), exported.readUInt32BE(20)], [320, 440]);
    const exportedPixels = await page.evaluate(async data => {
      const image = new Image();
      image.src = "data:image/png;base64," + data;
      await image.decode();
      const canvas = document.createElement("canvas");
      canvas.width = image.width; canvas.height = image.height;
      const ctx = canvas.getContext("2d");
      ctx.drawImage(image, 0, 0);
      return [[3, 3], [123, 166], [224, 220], [224, 10]].map(([x, y]) => [...ctx.getImageData(x, y, 1, 1).data]);
    }, exported.toString("base64"));
    assert.deepEqual(exportedPixels, [[242, 32, 32, 255], [242, 32, 32, 255], [40, 74, 112, 255], [0, 0, 0, 0]]);
    await screen.dblclick();
    await screen.locator(":scope > .page-surface").waitFor();
    await assertAlignment();
    const node = screen.locator('[data-node-id="target01"]');
    await node.click();
    await page.locator(".selection-box").waitFor();
    const readPixel = async (x, y) => {
      const bytes = await page.screenshot({ clip: { x: Math.floor(x), y: Math.floor(y), width: 1, height: 1 } });
      return page.evaluate(async data => {
        const image = new Image();
        image.src = "data:image/png;base64," + data;
        await image.decode();
        const ctx = document.createElement("canvas").getContext("2d");
        ctx.drawImage(image, 0, 0);
        return [...ctx.getImageData(0, 0, 1, 1).data];
      }, bytes.toString("base64"));
    };
    const box = await node.boundingBox();
    assert.deepEqual(await readPixel(box.x + box.width / 2, box.y + box.height / 2), [242, 32, 32, 255]);
    const frame = await overlay.boundingBox();
    assert.deepEqual(await readPixel(frame.x + frame.width * 0.7, frame.y + frame.height * 0.5), [40, 74, 112, 255]);
    const snapshotPixel = await page.evaluate(async () => {
      const { rasterizePage } = await import("/editor/page-snapshot.ts");
      const surface = document.querySelector(".page-editing > .page-surface");
      const canvas = await rasterizePage(surface, { width: 240, height: 300 });
      return [...canvas.getContext("2d").getImageData(40, 80, 1, 1).data];
    });
    assert.deepEqual(snapshotPixel, [40, 74, 112, 255]);

    await open();
    await choose(await png("Replacement.png", "#31d062"));
    await page.waitForFunction(() => document.querySelector("#workbench-foreground-image").value === "Replacement.png");
    await page.reload();
    assert.deepEqual(await previewPixel(), [49, 208, 98, 255]);
    await open();
    assert.equal(await setting.inputValue(), "Replacement.png");
    await page.getByRole("button", { name: "清空默认前景图" }).click();
    await page.waitForFunction(() => document.querySelector("#workbench-foreground-image").value === "");
    await page.reload();
    await screen.waitFor();
    assert.equal(await overlays.count(), 0);
    assert.deepEqual(await previewPixel(), [40, 74, 112, 255]);
    assert.deepEqual(await page.evaluate(key => JSON.parse(localStorage.getItem(key)), documentKey), fixture);
    assert.deepEqual(errors, []);
    console.log("PASS default foreground selection, geometry, compositing, hit testing, snapshot, replacement and persistence");
  } finally { await browser.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });

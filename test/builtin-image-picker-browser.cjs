const assert = require("node:assert/strict");
const fs = require("node:fs"), os = require("node:os"), path = require("node:path");
const { chromium } = require(process.env.GAMEFLOW_PLAYWRIGHT_MODULE || "playwright");

(async () => {
  const browser = await chromium.launch({ channel: process.env.GAMEFLOW_BROWSER_CHANNEL || "msedge", headless: true });
  const context = await browser.newContext({ viewport: { width: 1500, height: 1000 } });
  const page = await context.newPage(), errors = [];
  const output = fs.mkdtempSync(path.join(os.tmpdir(), "gameflow-image-picker-"));
  const sizeKey = "gameflow.builtinImagePicker.size.v1", documentKey = "gameflow.prototype.v1";
  page.on("pageerror", error => errors.push(error.message));
  const picker = page.getByRole("dialog", { name: "内置图片资源", exact: true });
  const settle = () => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  const open = async (slot = "普通图片") => {
    await page.getByRole("button", { name: "选择" + slot, exact: true }).click();
    await picker.waitFor();
    await settle();
  };
  const close = async () => {
    await picker.getByRole("button", { name: "关闭图片资源", exact: true }).click();
    await picker.waitFor({ state: "hidden" });
  };
  const enter = async () => {
    await page.locator(".page-caption").dblclick();
    await page.locator(".page-editing").waitFor();
    await page.locator(".layer-panel").getByRole("button", { name: "测试按钮", exact: true }).click();
  };
  const dimensions = async () => { const { width, height } = await picker.boundingBox(); return { width, height }; };
  const saved = () => page.evaluate(key => JSON.parse(localStorage.getItem(key)), sizeKey);
  const drag = async (edge, dx, dy) => {
    const handle = await picker.locator(`.sync-resize-edge[data-edge="${edge}"]`).boundingBox();
    const start = { x: handle.x + handle.width / 2, y: handle.y + handle.height / 2 };
    await page.mouse.move(start.x, start.y);
    await page.mouse.down();
    await page.mouse.move(start.x + dx, start.y + dy, { steps: 5 });
    await page.mouse.up();
    await settle();
  };
  try {
    await context.addInitScript(key => {
      if (!localStorage.getItem(key)) localStorage.setItem(key, JSON.stringify({
        schemaVersion: 5, elementIdScheme: "nanoid-8", documentId: "image-picker-test", title: "资源窗口尺寸",
        requirements: [], interactions: [], pages: [{ id: "page0001", name: "测试页面", kind: "screen",
          frame: { x: 0, y: 0, width: 640, height: 480 }, nodes: [{ id: "button01", name: "测试按钮", type: "button",
            frame: { x: 30, y: 20, width: 180, height: 40 }, normalSkin: { builtin: "button/green" } }] }]
      }));
    }, documentKey);
    await page.goto(process.env.GAMEFLOW_TEST_URL || "http://127.0.0.1:5191");
    await enter();
    const before = await page.evaluate(key => localStorage.getItem(key), documentKey);
    const undoDisabled = await page.getByRole("button", { name: /^撤销/ }).isDisabled();
    await open();
    assert.deepEqual(await dimensions(), { width: 960, height: 680 });
    const defaultBounds = await picker.boundingBox();
    for (const category of ["按钮", "色块", "圆形", "图标", "单选/复选"]) {
      await picker.getByRole("button", { name: category, exact: true }).click();
      assert.deepEqual(await picker.boundingBox(), defaultBounds, "category changes keep the same frame");
    }
    const heading = await picker.locator(".dialog-heading").boundingBox();
    const grab = { x: heading.x + 100, y: heading.y + heading.height / 2 };
    await page.mouse.move(grab.x, grab.y);
    await page.mouse.down();
    await page.mouse.move(grab.x + 70, grab.y - 40, { steps: 5 });
    await page.mouse.up();
    const moved = { ...defaultBounds, x: defaultBounds.x + 70, y: defaultBounds.y - 40 };
    assert.deepEqual(await picker.boundingBox(), moved);
    await page.mouse.move(grab.x + 70, grab.y - 40);
    await page.mouse.down();
    await page.mouse.move(grab.x + 120, grab.y);
    await page.evaluate(() => window.dispatchEvent(new Event("blur")));
    await page.mouse.up();
    assert.deepEqual(await picker.boundingBox(), moved, "losing focus cancels the active title drag");
    // The picker must work before the lazy synchronization CSS has ever loaded.
    assert.equal(await picker.locator(".sync-resize-edge").count(), 8);
    const cursors = { n: "ns-resize", e: "ew-resize", s: "ns-resize", w: "ew-resize", ne: "nesw-resize", se: "nwse-resize", sw: "nesw-resize", nw: "nwse-resize" };
    for (const [edge, cursor] of Object.entries(cursors)) {
      assert.equal(await picker.locator(`[data-edge="${edge}"]`).evaluate(element => getComputedStyle(element).cursor), cursor);
      const initial = await dimensions();
      const dx = edge.includes("e") ? -10 : edge.includes("w") ? 10 : 0;
      const dy = edge.includes("s") ? -10 : edge.includes("n") ? 10 : 0;
      await drag(edge, dx, dy);
      const expected = { width: initial.width - 2 * Math.abs(dx), height: initial.height - 2 * Math.abs(dy) };
      assert.deepEqual(await dimensions(), expected, `${edge}: the dragged edge follows the pointer`);
      assert.deepEqual(await saved(), expected, `${edge}: pointer release immediately persists the dimensions`);
    }
    const preferred = await dimensions();
    await close();
    await open("选中图片");
    assert.deepEqual(await dimensions(), preferred, "all image slots share the size preference");
    const reopened = await picker.boundingBox();
    assert.equal(reopened.x, (1500 - preferred.width) / 2, "reopening resets the title drag offset");
    assert.equal(reopened.y, (1000 - preferred.height) / 2, "reopening resets the title drag offset");
    await page.mouse.click(2, 2);
    await picker.waitFor({ state: "hidden" });
    assert.equal(await page.evaluate(key => localStorage.getItem(key), documentKey), before, "resizing never edits the document");
    assert.equal(await page.getByRole("button", { name: /^撤销/ }).isDisabled(), undoDisabled, "resizing creates no history entry");
    await page.reload();
    await enter();
    await open();
    assert.deepEqual(await dimensions(), preferred, "reload restores the preference");
    for (const viewport of [{ width: 420, height: 600 }, { width: 360, height: 480 }, { width: 600, height: 320 }]) {
      await page.setViewportSize(viewport);
      await settle();
      const bounds = await picker.boundingBox();
      assert.equal(bounds.width, Math.min(preferred.width, viewport.width - 32));
      assert.equal(bounds.height, Math.min(preferred.height, viewport.height - 32));
      assert.ok(bounds.x >= 16 && bounds.y >= 16 && bounds.x + bounds.width <= viewport.width - 16 && bounds.y + bounds.height <= viewport.height - 16);
      await picker.getByRole("button", { name: "图标", exact: true }).click();
      const search = picker.getByRole("textbox", { name: "搜索内置图片", exact: true });
      await search.fill("no-matching-image");
      assert.deepEqual(await picker.boundingBox(), bounds, "empty results keep the same frame");
      await search.fill("");
      assert.ok(await picker.locator(".builtin-image-grid").evaluate(element => element.clientHeight > 0 && element.scrollHeight > element.clientHeight));
      assert.deepEqual(await saved(), preferred, "automatic viewport fitting preserves the saved preference");
    }
    await close();
    await open();
    await page.setViewportSize({ width: 1500, height: 1000 });
    await settle();
    assert.deepEqual(await dimensions(), preferred, "opening in a small viewport then expanding restores the preference");
    await drag("se", 30, 20);
    assert.deepEqual(await dimensions(), { width: preferred.width + 60, height: preferred.height + 40 }, "outward dragging enlarges the picker");
    await picker.getByRole("button", { name: "色块", exact: true }).click();
    await page.screenshot({ path: path.join(output, "resized.png") });
    await drag("se", -1000, -1000);
    assert.deepEqual(await dimensions(), { width: 360, height: 300 }, "dragging respects minimum dimensions");
    await drag("se", 2000, 2000);
    assert.deepEqual(await dimensions(), { width: 1468, height: 968 }, "dragging respects viewport limits");
    await close();
    for (const invalid of ["invalid-json", '{"width":-1,"height":680}', '{"width":"Infinity","height":680}']) {
      await page.evaluate(({ key, value }) => localStorage.setItem(key, value), { key: sizeKey, value: invalid });
      await open();
      assert.deepEqual(await dimensions(), { width: 960, height: 680 }, "invalid storage falls back to defaults");
      await close();
    }
    await page.evaluate(key => localStorage.setItem(key, JSON.stringify({ width: 20, height: 20 })), sizeKey);
    await open();
    assert.deepEqual(await dimensions(), { width: 360, height: 300 }, "undersized stored values remain usable");
    await picker.getByRole("button", { name: "色块", exact: true }).click();
    await picker.getByRole("button", { name: "浅灰色块", exact: true }).click();
    await picker.waitFor({ state: "hidden" });
    assert.match(await page.locator('[data-image-slot="normalSkin"] .image-slot-value').innerText(), /浅灰色块/);
    await open();
    assert.deepEqual(await dimensions(), { width: 360, height: 300 }, "selection also preserves the displayed dimensions");
    assert.deepEqual(await saved(), { width: 360, height: 300 });
    await picker.press("Escape");
    await picker.waitFor({ state: "hidden" });
    await page.addInitScript(key => {
      for (const method of ["getItem", "setItem"]) {
        const original = Storage.prototype[method];
        Storage.prototype[method] = function (storageKey, ...args) {
          if (storageKey === key) throw new DOMException("Storage unavailable", "SecurityError");
          return original.call(this, storageKey, ...args);
        };
      }
    }, sizeKey);
    await page.reload();
    await enter();
    await open();
    assert.deepEqual(await dimensions(), { width: 960, height: 680 }, "unavailable storage falls back to defaults");
    await drag("se", -20, -20);
    assert.deepEqual(await dimensions(), { width: 920, height: 640 }, "resizing remains usable when persistence is unavailable");
    await close();
    assert.deepEqual(errors, []);
    console.log("PASS builtin image picker: defaults, eight resize edges, immediate persistence, slots, reload, viewport fitting, bounds, invalid storage and selection", output);
  } finally { await browser.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });

// Run against the Vite dev preview so Chromium's coverage can identify source functions.
const assert = require("node:assert/strict");
const { chromium } = require(process.env.GAMEFLOW_PLAYWRIGHT_MODULE || "playwright");
const fixture = require("../sample/排行榜.gameflow.json");

(async () => {
  const browser = await chromium.launch({ channel: process.env.GAMEFLOW_BROWSER_CHANNEL || "msedge" });
  try {
    const page = await browser.newPage({ viewport: { width: 1600, height: 960 } });
    const errors = [];
    page.on("pageerror", error => errors.push(error.message));
    await page.addInitScript(doc => localStorage.setItem("gameflow.prototype.v1", JSON.stringify(doc)), fixture);
    await page.addInitScript(() => {
      function sampleCamera() {
        const world = document.querySelector(".canvas-world:has(.page-group)");
        if (world) window.firstBoardTransform = world.style.transform;
        else requestAnimationFrame(sampleCamera);
      }
      requestAnimationFrame(sampleCamera);
      // Hold the first page's actual rasterization while the other pages are queued.
      const decode = HTMLImageElement.prototype.decode;
      HTMLImageElement.prototype.decode = async function () {
        if (this.src.startsWith("data:image/svg+xml") && this.src.includes("foreignObject")) {
          HTMLImageElement.prototype.decode = decode;
          await new Promise(resolve => { window.finishSlowPreview = resolve; });
        }
        return decode.call(this);
      };
    });
    const cdp = await page.context().newCDPSession(page);
    await cdp.send("Profiler.enable");
    await cdp.send("Profiler.startPreciseCoverage", { callCount: true, detailed: false });
    async function calls() {
      const { result } = await cdp.send("Profiler.takePreciseCoverage");
      const count = (file, name) => result.filter(script => script.url.includes(file))
        .flatMap(script => script.functions).filter(fn => fn.functionName === name)
        .reduce((sum, fn) => sum + fn.ranges[0].count, 0);
      return { layouts: count("ui-layout.ts", "resolvePageLayout"), nodes: count("node-view.tsx", "NodeView") };
    }
    const settle = () => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    await page.goto(process.env.GAMEFLOW_TEST_URL || "http://127.0.0.1:5191");
    const boards = page.locator(".page-group");
    await boards.last().waitFor();
    await page.waitForFunction(() => window.finishSlowPreview && window.firstBoardTransform);
    for (const reducedMotion of ["no-preference", "reduce"]) {
      await page.emulateMedia({ reducedMotion });
      await page.waitForFunction(() => {
        const loading = document.querySelector(".preview-stage")?.parentElement.querySelector(".page-preview-loading");
        return loading && getComputedStyle(loading, "::after").opacity === "1";
      });
      const visibleIndicators = await page.locator(".page-preview-loading").evaluateAll(items =>
        items.filter(el => getComputedStyle(el, "::after").opacity === "1").length);
      assert.equal(visibleIndicators, 1, "only the page being processed can show a loading indicator");
    }
    await page.evaluate(() => window.finishSlowPreview());
    await page.emulateMedia({ reducedMotion: "no-preference" });
    await page.waitForFunction(() => document.querySelectorAll(".page-preview-image canvas").length === document.querySelectorAll(".page-group").length);
    assert.equal(await boards.count(), fixture.pages.length);
    const world = page.locator(".canvas-world");
    assert.equal(await world.evaluate(el => el.style.transform), await page.evaluate(() => window.firstBoardTransform),
      "the first visible board frame uses the fitted overview camera");
    const camera = () => world.evaluate(el => {
      const rect = el.getBoundingClientRect();
      return { x: rect.x, y: rect.y, zoom: new DOMMatrix(getComputedStyle(el).transform).a };
    });
    const initial = await camera();
    const view = await page.locator(".canvas-viewport").boundingBox();
    await page.mouse.move(view.x + view.width / 2, view.y + view.height / 2);
    await page.mouse.wheel(0, Math.log(initial.zoom / 0.35) / 0.0018);
    await settle();
    const before = await camera();
    assert.ok(Math.abs(before.zoom - 0.35) < 0.002);
    const started = await calls();
    assert.ok(started.layouts > 0 && started.nodes > 0, "coverage must record the real layout and render functions");
    await page.evaluate(() => window.postMessage({ type: "sliceResourcesChanged", directory: undefined }, location.origin));
    await settle(); await settle();
    assert.equal((await calls()).nodes, 0, "disk export notifications do not redraw merged PSD/prototype previews");
    // Select an on-screen board away from overlays at this zoom.
    const hit = await boards.evaluateAll(items => {
      for (const item of items) {
        const r = item.getBoundingClientRect();
        const x = Math.round(r.x + r.width / 2), y = Math.round(r.y + r.height / 2);
        if (document.elementFromPoint(x, y)?.closest(".page-group") === item) return { id: item.dataset.pageId, x, y };
      }
    });
    assert.ok(hit, "at least one board must be visible");
    const board = page.locator(`[data-page-id="${hit.id}"]`);
    const original = await board.boundingBox();
    const dots = () => page.locator(".canvas-viewport > .canvas-dots").evaluate(el => el.style.backgroundPosition);
    const originalGrid = await dots();
    async function drag(button, x, y) {
      await page.mouse.move(x, y);
      await page.mouse.down({ button });
      await settle(); // Selection can legitimately render the inspector once.
      await calls();
      await page.mouse.move(x + 42, y + 21, { steps: 12 });
      await settle();
      return calls();
    }
    const pan = await drag("middle", hit.x, hit.y);
    const panned = await camera();
    assert.ok(Math.abs(panned.x - before.x - 42) < 1 && Math.abs(panned.y - before.y - 21) < 1);
    assert.notEqual(await dots(), originalGrid);
    await page.keyboard.press("Escape");
    await page.mouse.up({ button: "middle" });
    await settle();
    assert.deepEqual(await camera(), before);
    assert.equal(await dots(), originalGrid);

    const move = await drag("left", hit.x, hit.y);
    const moved = await board.boundingBox();
    assert.ok(Math.abs(moved.x - original.x - 42) < 1 && Math.abs(moved.y - original.y - 21) < 1);
    const inspector = page.locator(".inspector");
    const panel = await inspector.boundingBox();
    assert.ok(Math.abs(panel.x - Math.min(view.x + view.width - panel.width - 12, moved.x + moved.width + 16)) < 1);
    assert.deepEqual(await camera(), before);
    await page.mouse.up();
    await settle();
    assert.deepEqual(await board.boundingBox(), moved);
    await page.keyboard.press("Control+z");
    await settle();
    assert.deepEqual(await board.boundingBox(), original);
    await page.keyboard.press("Control+Shift+z");
    await settle();
    assert.deepEqual(await board.boundingBox(), moved);
    console.log(JSON.stringify({ pages: fixture.pages.length, zoom: before.zoom, moves: 12, pan, move }));
    assert.deepEqual(pan, { layouts: 0, nodes: 0 });
    assert.deepEqual(move, { layouts: 0, nodes: 0 });
    await page.mouse.dblclick(hit.x + 42, hit.y + 21);
    const editBoard = page.locator(".page-editing");
    await editBoard.waitFor();
    const editBox = await editBoard.boundingBox();
    const center = { x: Math.round(editBox.x + editBox.width / 2), y: Math.round(editBox.y + editBox.height / 2) };
    await page.locator(".layer-panel .layer-name").first().click();
    const selection = page.locator(".selection-box");
    const selected = await selection.boundingBox();
    const editCamera = await camera();
    await drag("middle", center.x, center.y);
    const during = await selection.boundingBox();
    assert.ok(Math.abs(during.x - selected.x - 42) < 1 && Math.abs(during.y - selected.y - 21) < 1);
    await page.mouse.up({ button: "middle" });
    await settle();
    assert.deepEqual(await selection.boundingBox(), during);
    const finalCamera = await camera();
    assert.ok(Math.abs(finalCamera.x - editCamera.x - 42) < 1 && Math.abs(finalCamera.y - editCamera.y - 21) < 1);

    // Release or cancel before the queued frame paints. Use a real active pointer for capture.
    const viewport = page.locator(".canvas-viewport");
    for (const end of ["pointercancel", "pointerup"]) {
      await viewport.evaluate(el => el.addEventListener("pointerdown", e => { el.dataset.testPointer = e.pointerId; }, { once: true }));
      await page.mouse.move(center.x, center.y);
      await page.mouse.down({ button: "middle" });
      await viewport.evaluate((el, { end, x, y }) => {
        const init = { pointerId: Number(el.dataset.testPointer), bubbles: true, clientY: y, isPrimary: true };
        el.dispatchEvent(new PointerEvent("pointermove", { ...init, clientX: x + 13, buttons: 4 }));
        el.dispatchEvent(new PointerEvent(end, { ...init, clientX: x + 19, button: 1 }));
        delete el.dataset.testPointer;
      }, { end, ...center });
      await page.mouse.up({ button: "middle" });
      await settle();
      const expectedX = finalCamera.x + (end === "pointerup" ? 19 : 0);
      assert.ok(Math.abs((await camera()).x - expectedX) < 1, end);
    }
    await page.getByRole("button", { name: "总览", exact: true }).click();
    // Simulate a host edit to the other board while its committed tree is hidden.
    const dense = { ...fixture, pages: ["left0001", "right001"].map((id, index) => ({
      id, name: id, rootType: "UIBox", kind: "screen", frame: { x: index * 260, y: 0, width: 240, height: 160 },
      nodes: Array.from({ length: 500 }, (_, i) => ({
        id: (index * 500 + i).toString(36).padStart(8, "0"), type: "text", name: "标题", text: id,
        hidden: i > 0, frame: { x: 0, y: 0, width: 180, height: 40 }
      }))
    })) };
    const receive = (document, documentVersion) => page.evaluate(message => window.postMessage(message, location.origin),
      { type: "documentChanged", document, documentVersion, dirty: true });
    await receive(dense, 100);
    const left = page.locator('[data-page-id="left0001"]'), right = page.locator('[data-page-id="right001"]');
    await left.locator(".page-caption").waitFor({ state: "attached" });
    await page.getByRole("button", { name: "适应画布", exact: true }).click();
    const bitmap = right.locator(".page-preview-image canvas");
    await bitmap.waitFor();
    const previousPixels = await bitmap.evaluate(el => el.toDataURL());
    await left.locator(".page-caption").dblclick();
    await page.locator(".page-editing").waitFor();
    assert.ok(await right.evaluate(el => el.hidden));
    dense.pages[1].nodes[0].text = "更新后的标题";
    await receive(dense, 101);
    const modeButton = name => page.getByRole("button", { name, exact: true });
    await modeButton("原型资源").click();
    await modeButton("预制体资源").click();
    await modeButton("总览").click();
    assert.equal(await right.locator("[data-art-state]").count(), 1);
    assert.equal(await bitmap.count(), 0);
    await modeButton("原型资源").click();
    await page.waitForFunction(before => {
      const updated = document.querySelector('[data-page-id="right001"] .page-preview-image canvas');
      return updated && updated.toDataURL() !== before;
    }, previousPixels);
    assert.equal(await right.locator("[data-art-state]").count(), 0);
    assert.equal(await right.locator(".node-text").count(), 0);
    const fitOnFirstOpen = await page.evaluate(() => window.firstBoardTransform);
    const beforeReload = await world.evaluate(el => el.style.transform);
    assert.notEqual(beforeReload, fitOnFirstOpen);
    await page.reload();
    await page.waitForFunction(() => window.firstBoardTransform);
    assert.equal(await page.evaluate(() => window.firstBoardTransform), beforeReload, "restore on the first frame");
    await page.evaluate(() => localStorage.setItem("gameflow.prototype.v1.overviewCamera", '{"x":0,"y":0,"zoom":0}'));
    await page.reload();
    await page.waitForFunction(() => window.firstBoardTransform);
    assert.equal(await page.evaluate(() => window.firstBoardTransform), fitOnFirstOpen, "invalid saved camera falls back to fit");
    assert.deepEqual(errors, []);
  } finally { await browser.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });

const assert = require("node:assert/strict");
const path = require("node:path");
const { chromium } = require(process.env.GAMEFLOW_PLAYWRIGHT_MODULE || "playwright");

(async () => {
  const browser = await chromium.launch({ channel: process.env.GAMEFLOW_BROWSER_CHANNEL || "msedge", headless: true });
  try {
    const page = await browser.newPage();
    const errors = []; page.on("pageerror", e => errors.push(e.message));
    await page.goto((process.env.GAMEFLOW_TEST_URL || "http://127.0.0.1:5196") + "/@fs/" + path.join(__dirname, "merged-resource-preview.html").replaceAll("\\", "/"));
    const node = id => page.locator(`[data-node-id="${id}"]`);
    const imagePath = id => node(id).locator("canvas").getAttribute("data-resource-path");
    const pixel = id => node(id).locator("canvas").evaluate(c => [...c.getContext("2d").getImageData(3, 3, 1, 1).data]);
    await node("match").locator("canvas").waitFor();
    await page.waitForFunction(() => !document.querySelector('[data-resource-status="loading"]'));
    assert.deepEqual(await pixel("match"), [255, 0, 0, 255]);
    assert.deepEqual(await pixel("button"), [255, 0, 0, 255], "art-only selected state uses the matched layer");
    for (const id of ["builtin", "ambiguous"]) assert.match(await imagePath(id), /_builtin_green\.png$/);
    assert.match(await imagePath("hierarchy"), /_builtin_yellow\.png$/, "same leaf name in a different parent must not match");
    assert.match(await imagePath("disabled"), /_builtin_red\.png$/, "missing disabled layer preserves the disabled prototype skin");
    assert.deepEqual(await pixel("custom"), [0, 255, 0, 255]);
    assert.deepEqual(await pixel("legacy"), [255, 0, 0, 255]);
    await node("import").locator("img").waitFor();
    assert.equal(await node("import").evaluate(n => n.style.width), "20px", "unmatched imported artwork retains natural size");
    assert.equal(await node("match").evaluate(n => n.style.width), "12px", "matched PSD natural size is used");
    assert.equal(await node("empty").locator("canvas,img").count(), 0, "explicit empty image stays empty");
    for (const state of ["loading", "error", "missing"]) {
      await page.getByRole("button", { name: state, exact: true }).click();
      await page.waitForFunction(() => document.querySelector('[data-node-id="button"] canvas')?.dataset.resourcePath.endsWith("_builtin_green.png"));
      assert.match(await imagePath("button"), /_builtin_green\.png$/, state + " art-only state returns to prototype normal");
      await node("import").locator("img").waitFor();
      assert.equal(await page.locator(".slice-resource-placeholder").count(), 0, state + " shows prototype instead of resource errors");
      if (state === "loading") assert.equal(await node("button").getAttribute("data-resource-status"), "loading");
      if (state === "error") assert.equal(await node("button").getAttribute("data-preview-fallback-error"), "true");
    }
    await page.getByRole("button", { name: "updated", exact: true }).click();
    await page.waitForFunction(() => {
      const c = document.querySelector('[data-node-id="match"] canvas');
      return c && c.getContext("2d").getImageData(3, 3, 1, 1).data[2] === 255;
    });
    assert.deepEqual(await pixel("button"), [0, 0, 255, 255], "updated PSD replaces fallback and old art");
    const snapshot = await page.evaluate(async () => {
      const { rasterizePage, waitForPageArtwork } = await import("/editor/page-snapshot.ts");
      const surface = document.querySelector(".page-surface");
      await waitForPageArtwork(surface);
      const bitmap = await rasterizePage(surface, { width: 600, height: 320 });
      return { width: bitmap.width, height: bitmap.height, text: document.querySelector('[data-node-id="currency"]').textContent,
        color: [...bitmap.getContext("2d").getImageData(8, 8, 1, 1).data] };
    });
    assert.deepEqual(snapshot, { width: 600, height: 320, text: "256W\u0003", color: [0, 0, 255, 255] }, "PSD control characters cannot break snapshots or alter the source text");
    await page.getByRole("button", { name: "mode", exact: true }).click();
    await node("match").locator('[data-resource-status="error"]').waitFor();
    assert.equal(await node("match").locator("canvas").count(), 0, "prefab does not silently substitute prototype pixels");
    assert.deepEqual(errors, []);
    console.log("PASS mixed PSD/prototype pixels, hierarchy, ambiguity, states, imported images, natural sizes, load/error fallback, PSD updates and prefab diagnostics");
  } finally { await browser.close(); }
})().catch(e => { console.error(e); process.exitCode = 1; });

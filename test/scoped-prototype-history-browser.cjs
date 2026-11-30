const assert = require("node:assert/strict");
const { chromium } = require(process.env.GAMEFLOW_PLAYWRIGHT_MODULE || "playwright");

(async () => {
  const browser = await chromium.launch({ channel: process.env.GAMEFLOW_BROWSER_CHANNEL || "msedge" });
  try {
    const tab = await browser.newPage({ viewport: { width: 1400, height: 900 } });
    const ids = ["board001", "board002"];
    const fixture = { schemaVersion: 5, elementIdScheme: "nanoid-8", documentId: "history", title: "历史测试",
      requirements: [], interactions: [{ id: "edge", fromPageId: ids[0], toPageId: ids[1], trigger: "打开" }],
      pages: ids.map((id, i) => ({ id, name: id, kind: "screen", frame: { x: i * 400, y: 0, width: 320, height: 300 },
        nodes: [{ id: "node000" + i, type: "text", text: id, name: id, frame: { x: 10, y: 10, width: 120, height: 40 } }] })) };
    const key = "gameflow.prototype.v1";
    await tab.addInitScript(({ key, fixture }) => localStorage.setItem(key, JSON.stringify(fixture)), { key, fixture });
    await tab.goto(process.env.GAMEFLOW_TEST_URL || "http://127.0.0.1:5196");
    const board = id => tab.locator('[data-page-id="' + id + '"] .page-caption');
    const state = () => tab.evaluate(key => JSON.parse(localStorage.getItem(key)), key);
    const press = async shortcut => {
      await tab.keyboard.press(shortcut);
      await tab.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    };
    const overview = () => tab.getByRole("button", { name: "总览", exact: true }).click();
    await board(ids[0]).click();
    await press("Delete");
    await board(ids[0]).waitFor({ state: "detached" });
    await board(ids[1]).dblclick();
    await tab.locator(".page-editing").waitFor();
    await press("Control+z");
    assert.deepEqual((await state()).pages.map(p => p.id), [ids[1]], "undo inside B must not restore deleted board A");
    await tab.locator(".layer-panel").getByRole("button", { name: ids[1], exact: true }).click();
    await press("Delete");
    assert.equal((await state()).pages[0].nodes.length, 0);
    await overview();
    await tab.getByRole("button", { name: /^撤销/ }).click();
    await board(ids[0]).waitFor();
    let doc = await state();
    assert.deepEqual(doc.pages[0], fixture.pages[0]);
    assert.deepEqual(doc.interactions, fixture.interactions);
    assert.equal(doc.pages[1].nodes.length, 0, "restoring A retains the layer deletion in B");
    await board(ids[1]).dblclick();
    await press("Control+z");
    assert.deepEqual((await state()).pages, fixture.pages);
    await overview();
    await press("Control+y");
    await board(ids[0]).waitFor({ state: "detached" });
    assert.deepEqual((await state()).interactions, []);
    await board(ids[1]).dblclick();
    await press("Control+Shift+z");
    doc = await state();
    assert.deepEqual(doc.pages.map(p => [p.id, p.nodes.length]), [[ids[1], 0]]);
    await overview();
    await press("Control+z");
    await board(ids[0]).dblclick();
    await tab.locator(".layer-panel").getByRole("button", { name: ids[0], exact: true }).click();
    await press("Delete");
    await overview();
    await press("Control+y");
    await board(ids[0]).waitFor({ state: "detached" });
    await press("Control+z");
    await board(ids[0]).waitFor();
    assert.equal((await state()).pages[0].nodes.length, 0, "restoring A again includes its latest edits");
    await board(ids[0]).dblclick();
    await press("Control+z");
    assert.deepEqual((await state()).pages[0], fixture.pages[0], "restored A retains its own undo stack");
    await overview();
    await board(ids[0]).click();
    await press("Delete");
    await board(ids[1]).click();
    await press("Delete");
    assert.equal((await state()).pages.length, 0);
    await press("Control+z");
    assert.deepEqual((await state()).pages.map(p => p.id), [ids[1]], "one undo on an empty canvas restores one board");
    await press("Control+z");
    assert.deepEqual((await state()).interactions, fixture.interactions);
    console.log("PASS deleting boards and layers with independent overview and page undo/redo");
  } finally { await browser.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });

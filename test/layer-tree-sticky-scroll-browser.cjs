const assert = require("node:assert/strict");
const { chromium } = require(process.env.GAMEFLOW_PLAYWRIGHT_MODULE || "playwright");
const sample = require("../sample/ui-components.gameflow.json");

(async () => {
  const browser = await chromium.launch({ channel: process.env.GAMEFLOW_BROWSER_CHANNEL || "msedge" });
  try {
    const page = await browser.newPage({ viewport: { width: 1440, height: 780 } });
    page.setDefaultTimeout(8000);
    const url = new URL(process.env.GAMEFLOW_TEST_URL || "http://127.0.0.1:5191");
    url.searchParams.set("sample", "ui-components");
    await page.goto(url.href);
    const board = page.locator(`[data-page-id="${sample.pages[0].id}"]`);
    await board.locator(".page-caption").dblclick();

    const panel = page.getByRole("complementary", { name: "控件层级树" });
    const viewport = panel.getByRole("region", { name: "图层内容" });
    const nodeId = name => sample.pages[0].nodes.find(node => node.name === name).id;
    const row = name => viewport.locator(`[data-layer-id="${nodeId(name)}"]`);
    const nameButton = name => row(name).locator(".layer-name");
    const scrollTop = () => viewport.evaluate(element => element.scrollTop);
    const groupNames = ["内容区", "道具网格", "道具 2"];

    for (const name of [...groupNames, "道具 5", "道具 6", "道具 7", "道具 8", "道具 9", "道具 10", "道具 11", "道具 12"]) {
      await row(name).getByRole("button", { name: `展开${name}`, exact: true }).click();
    }
    const height = (await row(groupNames[0]).boundingBox()).height;
    const scrollToRow = (name, offset) => row(name).evaluate((element, offset) => {
      const viewport = element.closest(".ui-scroll-area-viewport");
      viewport.scrollTop += element.parentElement.getBoundingClientRect().top - viewport.getBoundingClientRect().top - offset;
    }, offset);
    const visibleRowAt = offset => viewport.evaluate((element, offset) => {
      const rect = element.getBoundingClientRect();
      return document.elementFromPoint(rect.left + rect.width / 2, rect.top + offset)?.closest("[data-layer-id]")?.dataset.layerId;
    }, offset);
    async function assertStack(names) {
      for (const [level, name] of names.entries()) {
        const offset = level * height;
        const [bounds, view] = await Promise.all([row(name).boundingBox(), viewport.boundingBox()]);
        assert.ok(Math.abs(bounds.y - view.y - offset) < 1, `${name} should stick at offset ${offset}, got ${bounds.y - view.y}`);
        assert.equal(await visibleRowAt(offset + height / 2), nodeId(name));
      }
    }

    await scrollToRow(groupNames[2], height);
    await assertStack(groupNames);
    if (process.env.GAMEFLOW_STICKY_SCREENSHOT) {
      await page.mouse.move(1, 1);
      await panel.screenshot({ path: process.env.GAMEFLOW_STICKY_SCREENSHOT });
    }
    const pinnedScroll = await scrollTop();
    await nameButton(groupNames[2]).click();
    assert.equal(await row(groupNames[2]).getAttribute("aria-selected"), "true");
    const background = element => element.evaluate(node => getComputedStyle(node).backgroundColor);
    assert.notEqual(await background(row(groupNames[2])), await background(panel));
    assert.equal(await scrollTop(), pinnedScroll);
    const lock = row(groupNames[2]).getByRole("button", { name: "锁定道具 2", exact: true });
    await lock.click();
    await row(groupNames[2]).getByRole("button", { name: "解锁道具 2", exact: true }).click();
    await lock.waitFor();

    const target = "道具图标 2";
    await scrollToRow(target, height * 2 + 8);
    assert.equal(await visibleRowAt(height * 2 + 12), nodeId(groupNames[2]));
    await nameButton(target).evaluate(element => element.focus({ preventScroll: true }));
    assert.equal(await visibleRowAt(height * 3 + 12), nodeId(target));

    await page.getByRole("button", { name: "直选模式", exact: true }).click();
    await scrollToRow(target, height * 2 + 8);
    await board.locator(`[data-node-id="${nodeId(target)}"]`).click();
    assert.equal(await row(target).getAttribute("aria-selected"), "true");
    assert.equal(await visibleRowAt(height * 3 + 12), nodeId(target));

    await scrollToRow("道具 3", height * 2 + 10);
    assert.equal(await visibleRowAt(height * 2 + 5), nodeId(groupNames[2]));
    assert.equal(await visibleRowAt(height * 2 + 18), nodeId("道具 3"));
    await scrollToRow("道具 3", height * 2);
    assert.equal(await visibleRowAt(height * 2 + 12), nodeId("道具 3"));
    await assertStack(groupNames.slice(0, 2));

    await scrollToRow(groupNames[2], height * 2 - 8);
    await row(groupNames[2]).getByRole("button", { name: "折叠道具 2", exact: true }).click();
    assert.equal(await row(groupNames[2]).getAttribute("aria-expanded"), "false");
    assert.equal(await visibleRowAt(height * 2 + 12), nodeId(groupNames[2]));

    const search = panel.getByRole("searchbox");
    await search.fill("道具图标");
    // Item 2 has just one matching child, so its header can pin for one row of scrolling.
    await scrollToRow(groupNames[2], height * 2 - 8);
    await assertStack(groupNames);
    await search.press("Escape");
    assert.equal(await scrollTop(), 0);
    assert.equal(await row(groupNames[2]).getAttribute("aria-expanded"), "false");

    await page.setViewportSize({ width: 760, height: 410 });
    await page.waitForFunction(() => {
      const viewport = document.querySelector(".layer-tree-scroll .ui-scroll-area-viewport");
      const row = viewport.querySelector(".layer-row");
      const height = row.getBoundingClientRect().height;
      const limit = Math.floor(viewport.clientHeight / (height * 2));
      const expanded = [...viewport.querySelectorAll('.layer-row[aria-expanded="true"]')];
      return limit < 3 && expanded.every(row => row.classList.contains("layer-sticky") === (+row.getAttribute("aria-level") <= limit));
    });
    console.log("PASS layer sticky stacks, branch handoff, selection, focus reveal, collapse, search and narrow viewport");
  } finally {
    await browser.close();
  }
})().catch(error => { console.error(error); process.exitCode = 1; });

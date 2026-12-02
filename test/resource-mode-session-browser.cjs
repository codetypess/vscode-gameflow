const assert = require("node:assert/strict");
const { chromium } = require(process.env.GAMEFLOW_PLAYWRIGHT_MODULE || "playwright");

(async () => {
  const browser = await chromium.launch({ channel: process.env.GAMEFLOW_BROWSER_CHANNEL || "msedge", headless: true });
  try {
    const page = await browser.newPage();
    const toolbar = page.getByRole("group", { name: "资源显示模式", exact: true });
    const selected = toolbar.getByRole("button", { pressed: true });
    const storageKey = "gameflow.toolbar.resourceMode";
    const selectedMode = () => selected.getAttribute("aria-label");
    await page.goto((process.env.GAMEFLOW_TEST_URL || "http://127.0.0.1:5191") + "/?sample=ui-components");
    assert.equal(await selectedMode(), "原型资源");

    assert.equal(await toolbar.getByRole("button").count(), 2);
    for (const mode of ["预制体资源", "原型资源", "预制体资源"]) {
      await toolbar.getByRole("button", { name: mode, exact: true }).click();
      assert.equal(await selectedMode(), mode);
    }
    assert.equal(await page.evaluate(key => localStorage.getItem(key), storageKey), null, "switching modes does not write a preference");
    await page.reload();
    assert.equal(await selectedMode(), "原型资源");

    await page.evaluate(key => localStorage.setItem(key, "art"), storageKey);
    await page.reload();
    assert.equal(await selectedMode(), "原型资源", "reloaded editor ignores the old preference");
    console.log("Resource mode session checks passed");
  } finally {
    await browser.close();
  }
})().catch(error => {
  console.error(error);
  process.exitCode = 1;
});

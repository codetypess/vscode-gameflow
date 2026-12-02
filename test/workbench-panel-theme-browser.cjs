const assert = require("node:assert/strict");
const path = require("node:path");
const { chromium } = require(process.env.GAMEFLOW_PLAYWRIGHT_MODULE || "playwright");

(async () => {
  const browser = await chromium.launch({ channel: process.env.GAMEFLOW_BROWSER_CHANNEL || "msedge" });
  try {
    const page = await browser.newPage({ viewport: { width: 1440, height: 960 } });
    const url = new URL(process.env.GAMEFLOW_TEST_URL || "http://127.0.0.1:5191");
    url.searchParams.set("sample", "ui-components");
    await page.goto(url.href);
    await page.addStyleTag({ content: "* { transition: none !important; }" });
    await page.locator(".page-caption").first().dblclick();
    const tree = page.locator(".layer-panel");
    const row = tree.getByRole("treeitem").first();
    const inspector = page.locator(".inspector");
    const input = inspector.getByRole("textbox", { name: "页面名称", exact: true });
    const select = inspector.getByRole("combobox", { name: "页面类型", exact: true });
    const root = tree.locator(".tree-root");

    async function setTheme(values) {
      await page.evaluate(colors => {
        for (const [key, value] of Object.entries(colors)) {
          document.documentElement.style.setProperty("--vscode-" + key, value);
        }
      }, values);
    }
    const background = (element, pseudo) => element.evaluate((el, part) => getComputedStyle(el, part).backgroundColor, pseudo);
    const selectedGreen = "rgb(35, 134, 54)";
    await setTheme({
      "sideBar-background": "#010409", "editor-background": "#0d1117", "editorWidget-background": "#161b22",
      "sideBarSectionHeader-background": "#383838",
      "input-background": "#121314", "dropdown-background": "#242526", "dropdown-listBackground": "#343536",
      "list-activeSelectionBackground": "#313233", "list-inactiveSelectionBackground": "#414243"
    });
    assert.equal(await background(tree), await background(inspector));
    assert.equal(await background(tree.locator(".floating-heading")), await background(inspector.locator(".floating-heading")));
    assert.equal(await background(inspector), "rgb(13, 17, 23)");
    assert.equal(await background(input), "rgb(18, 19, 20)");
    assert.equal(await background(select), "rgb(36, 37, 38)");
    assert.equal((await row.boundingBox()).height, 26);
    await root.click();
    assert.equal(await background(root), selectedGreen);
    await input.focus();
    assert.equal(await background(root), selectedGreen);

    await row.locator(".layer-name").click();
    assert.equal(await row.getAttribute("aria-selected"), "true");
    assert.ok(await tree.evaluate(el => el.matches(":focus-within")));
    assert.equal(await background(row), selectedGreen);
    await page.getByRole("button", { name: /^工作台模式/ }).focus();
    assert.ok(await tree.evaluate(el => !el.matches(":focus-within")));
    assert.equal(await background(row), selectedGreen);
    await root.click();

    // Updating live host tokens must restyle the same open panel.
    await setTheme({ "sideBar-background": "#fafafa", "editor-background": "#ffffff", "dropdown-background": "#eeeeee" });
    assert.equal(await background(tree), await background(inspector));
    assert.equal(await background(inspector), "rgb(255, 255, 255)");
    assert.equal(await background(select), "rgb(238, 238, 238)");
    const previous = await select.inputValue();
    await select.click();
    await select.locator("option").last().waitFor({ state: "visible" });
    assert.equal(await background(select, "::picker(select)"), "rgb(52, 53, 54)");
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("Escape");
    assert.equal(await select.inputValue(), previous);
    await select.click();
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("Enter");
    assert.equal(await select.inputValue(), "UITop");
    assert.ok(await select.evaluate(el => el === document.activeElement));
    await page.getByRole("button", { name: /^工作台模式/ }).click();
    await page.getByRole("menuitem", { name: "PSD 切图", exact: true }).click();
    await page.getByLabel("打开切图 PSD", { exact: true }).setInputFiles(path.join(__dirname, "../examples/psd-metadata/GameFlow-PSD-Metadata-Sample.psd"));
    const psdTree = page.locator(".psd-tree-panel"), psdProperties = page.locator(".psd-properties");
    await psdTree.waitFor();
    assert.equal(await background(psdTree), await background(psdProperties));
    assert.equal(await background(psdTree.locator(".floating-heading")), await background(psdProperties.locator(".floating-heading")));
    const psdRow = psdTree.locator(".psd-tree-row[data-layer-key]").first();
    await psdRow.locator(".psd-tree-label").click();
    assert.equal(await psdRow.getAttribute("aria-selected"), "true");
    assert.ok(await psdTree.evaluate(el => el.matches(":focus-within")));
    assert.equal(await background(psdRow), selectedGreen);
    await page.getByRole("button", { name: /^工作台模式/ }).focus();
    assert.ok(await psdTree.evaluate(el => !el.matches(":focus-within")));
    assert.equal(await background(psdRow), selectedGreen);
    console.log("PASS prototype and PSD panel themes, tree density and focus, native dropdown selection and cancellation");
  } finally {
    await browser.close();
  }
})().catch(error => { console.error(error); process.exitCode = 1; });

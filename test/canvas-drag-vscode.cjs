// node test/canvas-drag-vscode.cjs <self-contained .gameflow.json> [extension directory]
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const assert = require("node:assert/strict");
const { spawn } = require("node:child_process");
const { setTimeout: delay } = require("node:timers/promises");
const { chromium } = require(process.env.GAMEFLOW_PLAYWRIGHT_MODULE || "playwright");

async function until(read, label) {
  const end = Date.now() + 60000;
  do {
    const value = await read();
    if (value) return value;
    await delay(200);
  } while (Date.now() < end);
  throw Error(`Timed out waiting for ${label}`);
}

async function main() {
  const source = path.resolve(process.argv[2]);
  const extension = path.resolve(process.argv[3] || path.join(__dirname, ".."));
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), "gameflow-canvas-profile-"));
  const user = path.join(temp, "User");
  fs.mkdirSync(user);
  fs.writeFileSync(path.join(user, "settings.json"), JSON.stringify({
    "workbench.startupEditor": "none", "gameflow.checkForUpdates": false,
    "workbench.editor.enablePreview": false, "workbench.tips.enabled": false,
    "window.newWindowDimensions": "maximized", "telemetry.telemetryLevel": "off"
  }));
  const file = path.join(temp, path.basename(source));
  fs.copyFileSync(source, file);
  const psdCacheTest = !!process.env.GAMEFLOW_PSD_PREVIEW_CACHE;
  const fixedTime = new Date("2026-01-01T00:00:00Z");
  const bindings = psdCacheTest ? JSON.parse(fs.readFileSync(file, "utf8")).pages.map(p => p.artPsd.source) : [];
  for (const name of bindings) {
    assert.equal(path.basename(name), name);
    for (const sibling of [name, name.replace(/\.psd$/i, ".meta.json")]) {
      const original = path.join(path.dirname(source), sibling);
      if (fs.existsSync(original)) fs.copyFileSync(original, path.join(temp, sibling));
    }
    fs.utimesSync(path.join(temp, name), fixedTime, fixedTime);
  }
  const opener = path.join(temp, "open-canvas.cjs");
  fs.writeFileSync(opener, `const vscode = require("vscode");
    exports.run = async () => {
      const fs = require("node:fs");
      const file = ${JSON.stringify(file)};
      const open = (target = file) => vscode.commands.executeCommand("vscode.openWith", vscode.Uri.file(target), "gameflow.canvasEditor");
      await open();
      if (${psdCacheTest}) {
        for (let i = 1; i <= 3; i++) {
          while (!fs.existsSync(file + ".switch" + i)) await new Promise(resolve => setTimeout(resolve, 10));
          await vscode.commands.executeCommand("workbench.action.closeActiveEditor");
          fs.writeFileSync(file + ".closed" + i, "");
          while (!fs.existsSync(file + ".resume" + i)) await new Promise(resolve => setTimeout(resolve, 10));
          await open();
          fs.writeFileSync(file + ".opened" + i, "");
        }
      } else if (${!!process.env.GAMEFLOW_RESTORE_CAMERA}) {
        const path = require("node:path");
        const other = path.join(path.dirname(file), "other", path.basename(file));
        fs.mkdirSync(path.dirname(other));
        fs.copyFileSync(file, other);
        for (const [i, target] of [file, other, file].entries()) {
          while (!fs.existsSync(file + ".switch" + i)) await new Promise(resolve => setTimeout(resolve, 10));
          await vscode.commands.executeCommand("workbench.action.closeActiveEditor");
          await open(target);
          fs.writeFileSync(file + ".opened" + i, "");
        }
      } else if (${!!process.env.GAMEFLOW_REOPEN_CACHE}) for (let i = 1; i <= 2; i++) {
        while (!fs.existsSync(file + ".reopen" + i)) await new Promise(resolve => setTimeout(resolve, 50));
        await vscode.commands.executeCommand("workbench.action.closeActiveEditor");
        if (i === 2) {
          const doc = JSON.parse(fs.readFileSync(file, "utf8").replace(/^\\uFEFF/, ""));
          doc.pages[0].background = doc.pages[0].background === "#4d9547" ? "#3991aa" : "#4d9547";
          fs.writeFileSync(file, JSON.stringify(doc));
        }
        await open();
        fs.writeFileSync(file + ".opened" + i, "");
      }
      await new Promise(resolve => setTimeout(resolve, 300000));
    };`);
  const code = process.env.GAMEFLOW_VSCODE_PATH || path.join(process.env.LOCALAPPDATA, "Programs/Microsoft VS Code/Code.exe");
  const proc = spawn(code, ["--new-window", "--remote-debugging-port=0", "--remote-debugging-address=127.0.0.1",
    "--user-data-dir", temp, "--extensions-dir", path.join(temp, "extensions"), "--disable-workspace-trust",
    "--skip-welcome", "--skip-release-notes", "--disable-updates", "--extensionDevelopmentPath", extension, "--extensionTestsPath", opener],
    { windowsHide: true, stdio: "ignore" });
  let connection;
  try {
    const port = await until(() => {
      if (proc.exitCode !== null) throw Error(`VS Code exited with ${proc.exitCode}`);
      const endpoint = path.join(temp, "DevToolsActivePort");
      return fs.existsSync(endpoint) && fs.readFileSync(endpoint, "utf8").split(/\r?\n/)[0];
    }, "isolated VS Code");
    connection = await chromium.connectOverCDP(`http://127.0.0.1:${port}`);
    const findFrame = () => until(async () => {
      for (const page of connection.contexts()[0].pages()) for (const frame of page.frames()) {
        if (await frame.locator(".page-group").count().catch(() => 0)) return frame;
      }
    }, "prototype Webview").catch(async error => {
      for (const p of connection.contexts()[0].pages()) console.error(await p.title(), p.frames().map(f => f.url().split("?")[0]), (await p.locator("body").innerText()).slice(-900));
      throw error;
    });
    let frame = await findFrame();
    const page = frame.page();
    if (psdCacheTest) {
      const count = bindings.length;
      const waitMode = async mode => {
        const pictures = frame.locator(`[data-preview-mode="${mode}"][data-preview-ready="true"] > :is(canvas,img)`);
        await until(async () => (await pictures.count()) === count, mode + " whole page previews").catch(async error => {
          console.error(await frame.locator(".page-group").evaluateAll(boards => boards.map(b => ({ id: b.dataset.pageId,
            loading: b.dataset.previewAssetsLoading, ready: b.querySelector("[data-preview-ready]")?.outerHTML.slice(0, 180),
            status: b.querySelector("[data-art-state]")?.textContent, fallback: !!b.querySelector(".page-surface"),
            active: b.hasAttribute("data-preview-active"), stage: !!b.querySelector(".preview-stage"), importLoading: b.querySelector(".page-surface")?.dataset.previewLoading,
            imagesPending: [...b.querySelectorAll("img")].filter(i => !i.complete).length,
            pending: b.querySelectorAll('[data-resource-status="loading"]').length, errors: [...b.querySelectorAll('[data-resource-status="error"],.slice-resource-error')].map(n => n.textContent) }))));
          throw error;
        });
        return pictures.evaluateAll(nodes => nodes.map(n => n.dataset.previewSource));
      };
      const art = () => waitMode("art");
      const original = path.join(path.dirname(source), bindings[0]), copy = path.join(temp, bindings[0]);
      const reopen = async (i, update) => {
        fs.writeFileSync(file + ".switch" + i, "");
        await until(() => fs.existsSync(file + ".closed" + i), "close editor");
        update();
        fs.writeFileSync(file + ".resume" + i, "");
        await until(() => fs.existsSync(file + ".opened" + i), "reopen editor");
        frame = await findFrame();
      };
      const cold = await art();
      // The profile starts empty. A dependency becoming ready can rehydrate a PNG
      // already generated during this cold open, before all boards are ready.
      assert.ok(cold.every(s => s === "render" || s === "disk"));
      const dir = path.join(user, "globalStorage/codetypess.vscode-gameflow/page-previews");
      await until(() => fs.existsSync(dir) && fs.readdirSync(dir).filter(n => n.endsWith(".png")).length >= count, "disk cache populated");
      await reopen(1, () => {
        // An invalid PSD proves a hit needs neither the file contents nor a layer tree.
        fs.writeFileSync(copy, Buffer.alloc(fs.statSync(copy).size));
        fs.utimesSync(copy, fixedTime, fixedTime);
      });
      const warm = await art();
      assert.ok(warm.every(s => s === "disk"));
      await reopen(2, () => fs.copyFileSync(original, copy));
      const psdChanged = await art();
      assert.equal(psdChanged[0], "render");
      await reopen(3, () => fs.appendFileSync(copy.replace(/\.psd$/i, ".meta.json"), "\n"));
      const configChanged = await art();
      assert.equal(configChanged[0], "render");
      // A same-size external save while the editor stays open must invalidate the live picture.
      const board = frame.locator(".page-group").first();
      await frame.evaluate(() => window.addEventListener("message", ({data}) => {
        if (data?.type === "pagePsdResult" && data.error) window.failedUpdatedPsd = true;
      }));
      const oldPreview = await board.locator('[data-preview-ready="true"] > :is(canvas,img)').evaluate(n => n instanceof HTMLCanvasElement ? n.toDataURL() : n.src);
      fs.writeFileSync(copy, Buffer.alloc(fs.statSync(copy).size));
      await until(() => frame.evaluate(() => window.failedUpdatedPsd), "invalid PSD detected");
      await waitMode("art");
      assert.equal(await board.locator('[data-art-state="error"]').count(), 0, "broken PSD falls back to prototype");
      const fallbackPreview = await board.locator('[data-preview-ready="true"] > :is(canvas,img)').evaluate(n => n instanceof HTMLCanvasElement ? n.toDataURL() : n.src);
      assert.notEqual(fallbackPreview, oldPreview, "broken PSD must replace old artwork with prototype fallback");
      const restored = fs.readFileSync(original);
      const expectedHash = require("node:crypto").createHash("sha256").update(restored).digest("hex");
      await frame.evaluate(hash => {
        window.addEventListener("message", function observe({data}) {
          if (data?.type !== "pagePsdResult" || data.draft?.sourceHash !== hash || !data.base64) return;
          window.removeEventListener("message", observe);
          window.loadedUpdatedPsd = true;
        });
      }, expectedHash);
      // Write a fresh version; Windows file copies can preserve an older cached mtime.
      fs.writeFileSync(copy, restored);
      await until(() => frame.evaluate(() => window.loadedUpdatedPsd), "reparse externally saved PSD");
      const liveUpdate = await waitMode("art");
      await frame.getByRole("button", {name:"工作台设置", exact:true}).click();
      const sentinel = path.join(dir, "e".repeat(64) + ".png");
      fs.writeFileSync(sentinel, Buffer.from([1]));
      await frame.evaluate(() => {
        const first = window.firstAfterClear = new Map();
        window.addEventListener("message", function cleared({data}) {
          if (data?.type !== "previewCacheCleared") return;
          window.removeEventListener("message", cleared);
          const old = new Set(document.querySelectorAll(".page-group"));
          const observer = new MutationObserver(() => {
            for (const board of document.querySelectorAll(".page-group")) {
              if (old.has(board) || first.has(board.dataset.pageId)) continue;
              const pic = board.querySelector('[data-preview-ready="true"] > [data-preview-source]');
              if (pic) first.set(board.dataset.pageId, pic.dataset.previewSource);
            }
            if (first.size === old.size) observer.disconnect();
          });
          observer.observe(document.querySelector(".canvas-world"), {childList: true, subtree: true});
        });
      });
      await frame.getByRole("button", {name:"清除所有预览缓存", exact:true}).click();
      await frame.getByText("已清除，打开的画板将重新生成预览。", {exact:true}).waitFor();
      await until(async () => await frame.evaluate(() => window.firstAfterClear.size) === count, "new pictures after clearing");
      assert.ok(!fs.existsSync(sentinel), "clear also removes previews of closed documents");
      const cleared = await frame.evaluate(() => Array.from(window.firstAfterClear.values()));
      assert.ok(cleared.every(s => s === "render"));
      console.log(JSON.stringify({cold, warm, psdChanged, configChanged, liveUpdate, cleared}));
      return;
    }
    if (process.env.GAMEFLOW_RESTORE_CAMERA) {
      const readCamera = () => frame.locator(".canvas-world").evaluate(el => {
        const {a, e, f} = new DOMMatrix(el.style.transform);
        return { x: e, y: f, zoom: a };
      });
      const reopen = async i => {
        fs.writeFileSync(file + ".switch" + i, "");
        await until(() => fs.existsSync(file + ".opened" + i), "switch prototype file");
        frame = await findFrame();
        assert.equal(await frame.locator(".page-editing").count(), 0);
        return readCamera();
      };
      const fitted = await readCamera();
      const area = await frame.locator(".canvas-viewport").boundingBox();
      const x = area.x + area.width / 2, y = area.y + area.height / 2;
      const zoom = fitted.zoom < .5 ? .5 : .25;
      await page.mouse.move(x, y);
      await page.mouse.wheel(0, Math.log(fitted.zoom / zoom) / .0018);
      await until(async () => Math.abs((await readCamera()).zoom - zoom) < .001, "overview zoom");
      const beforePan = await readCamera();
      await page.mouse.down({ button: "middle" });
      await page.mouse.move(x + 80, y + 40, { steps: 3 });
      await page.mouse.up({ button: "middle" });
      const moved = { x: beforePan.x + 80, y: beforePan.y + 40, zoom: beforePan.zoom };
      const saved = await reopen(0);
      assert.deepEqual(saved, moved, "close immediately after panning must preserve position and zoom");
      const board = frame.locator(".page-group").first();
      await board.locator(".page-caption").dispatchEvent("dblclick");
      await frame.locator(".page-editing").waitFor();
      assert.notDeepEqual(await readCamera(), saved);
      assert.deepEqual(await reopen(1), fitted, "a same-name copy must start with its own fit");
      assert.deepEqual(await reopen(2), saved, "closing inside a page must preserve its overview");
      assert.deepEqual(fs.readFileSync(file), fs.readFileSync(source), "view changes leave prototype contents intact");
      console.log(JSON.stringify({ fitted, restored: saved, pages: await frame.locator(".page-group").count() }));
      return;
    }
    if (process.env.GAMEFLOW_PAGE_BITMAPS) {
      const start = performance.now();
      const bitmapCount = () => frame.locator(".page-preview-image > :is(canvas, img)").count();
      await frame.evaluate(() => {
        window.previewStarts = [];
        new MutationObserver(records => {
          for (const record of records) for (const node of record.addedNodes) {
            if (!(node instanceof Element) || !node.matches(".preview-stage")) continue;
            const view = document.querySelector(".canvas-viewport").getBoundingClientRect();
            const queued = [...document.querySelectorAll(".page-preview-loading")].map(el => el.closest(".page-group"));
            const score = el => {
              const r = el.getBoundingClientRect();
              const visible = r.right > view.left && r.left < view.right && r.bottom > view.top && r.top < view.bottom;
              return (visible ? 0 : 1e8) + Math.hypot(r.left+r.width/2-view.left-view.width/2, r.top+r.height/2-view.top-view.height/2);
            };
            const first = queued.sort((a,b) => score(a)-score(b))[0];
            window.previewStarts.push({ time: document.timeline.currentTime, nearest: first && score(node.closest(".page-group")) <= score(first)+1 });
          }
        }).observe(document.querySelector(".canvas-world"), { subtree: true, childList: true });
      });
      await until(bitmapCount, "first whole-page bitmap");
      const firstMs = Math.round(performance.now() - start);
      const total = await frame.locator(".page-group").count();
      const area = await frame.locator(".canvas-viewport").boundingBox();
      await page.mouse.move(area.x + 80, area.y + 140);
      await page.mouse.down({button:"middle"});
      await page.mouse.move(area.x + 150, area.y + 165, { steps: 4 });
      const pressed = await bitmapCount();
      await until(async () => await bitmapCount() >= pressed + 2, "new whole-page bitmaps during a held pan");
      await page.keyboard.press("Escape");
      await page.mouse.up({button:"middle"});
      await until(async () => await bitmapCount() === total, "all whole-page bitmaps");
      const starts = await frame.evaluate(() => window.previewStarts);
      assert.ok(starts.length > 2 && starts.some(s => s.nearest));
      assert.equal(new Set(starts.map(s => s.time)).size, starts.length, "at most one board starts in an animation frame");
      console.log(JSON.stringify({ firstMs, allMs: Math.round(performance.now() - start), bitmaps: total,
        overviewControls: await frame.locator(".canvas-world .node-body").count() }));
      assert.equal(await frame.locator(".canvas-world .node-body").count(), 0);
      if (process.env.GAMEFLOW_REOPEN_CACHE) {
        const cacheDir = path.join(user, "globalStorage", "codetypess.vscode-gameflow", "page-previews");
        await until(() => fs.existsSync(cacheDir) && fs.readdirSync(cacheDir).filter(n => n.endsWith(".png")).length >= total, "persisted PNGs");
        const savedSizes = fs.readdirSync(cacheDir).filter(n => n.endsWith(".png")).map(name => {
          const bytes = fs.readFileSync(path.join(cacheDir, name));
          return bytes.readUInt32BE(16) + "x" + bytes.readUInt32BE(20);
        });
        const designSizes = JSON.parse(fs.readFileSync(file, "utf8").replace(/^\uFEFF/, "")).pages.map(({ frame }) => {
          const width = Math.round(frame.width), height = Math.round(frame.height);
          const scale = Math.min(1, 1536 / Math.max(width, height));
          return Math.max(1, Math.floor(width * scale)) + "x" + Math.max(1, Math.floor(height * scale));
        });
        assert.deepEqual(savedSizes.sort(), designSizes.sort(), "on-disk previews use the design size up to the edge limit");
        for (let i = 1; i <= 2; i++) {
          fs.writeFileSync(file + ".reopen" + i, "");
          await until(() => fs.existsSync(file + ".opened" + i), "editor reopened");
          frame = await findFrame();
          const began = performance.now();
          await until(async () => await bitmapCount() === total, "reopened bitmaps");
          const disk = await frame.locator('.page-preview-image > [data-preview-source="disk"]').count();
          console.log(JSON.stringify({ reopen: i, disk, rendered: total - disk, ms: Math.round(performance.now() - began) }));
          assert.equal(disk, total - (i === 2 ? 1 : 0), "only changed artwork should regenerate");
        }
      }
    }
    const viewport = frame.locator(".canvas-viewport");
    const bounds = await viewport.boundingBox();
    const world = frame.locator(".canvas-world");
    const zoom = () => world.evaluate(el => new DOMMatrix(getComputedStyle(el).transform).a);
    const center = { x: Math.round(bounds.x + bounds.width / 2), y: Math.round(bounds.y + bounds.height / 2) };
    await page.mouse.move(center.x, center.y);
    await page.mouse.wheel(0, Math.log(await zoom() / 0.35) / 0.0018);
    await until(async () => Math.abs(await zoom() - .35) < .002, "35% zoom");
    // Position the first row as in the overview where the issue was reported.
    const returnPage = process.env.GAMEFLOW_RETURN_PAGE;
    const board = returnPage ? frame.locator(".page-group").filter({ has: frame.getByText(returnPage, { exact: true }).and(frame.locator(".page-caption-name")) }) : frame.locator(".page-group").first();
    for (let i = 0; i < 12; i++) {
      const first = await board.boundingBox();
      const dx = Math.round(bounds.x + 60 - first.x), dy = Math.round(bounds.y + 70 - first.y);
      if (Math.abs(dx) + Math.abs(dy) < 4) break;
      const clamp = (value, max) => Math.min(max, Math.max(-max, value));
      await page.mouse.move(center.x, center.y);
      await page.mouse.down({ button: "middle" });
      await page.mouse.move(center.x + clamp(dx, bounds.width / 3), center.y + clamp(dy, bounds.height / 3), { steps: 3 });
      await page.mouse.up({ button: "middle" });
      await delay(150);
    }
    await delay(800);
    if (process.env.GAMEFLOW_PAGE_BITMAPS && returnPage) {
      const location = await board.boundingBox();
      await page.mouse.move(location.x + location.width / 2, location.y + location.height / 2);
      await page.mouse.wheel(0, Math.log(await zoom()) / 0.0018);
      await until(async () => Math.abs(await zoom() - 1) < .003, "100% zoom");
      const frameSize = await board.evaluate(el => [parseFloat(el.style.width), parseFloat(el.style.height)]);
      const rounded = frameSize.map(Math.round);
      const scale = Math.min(1, 1536 / Math.max(...rounded));
      const expected = rounded.map(n => Math.max(1, Math.floor(n * scale)));
      const size = await until(async () => {
        const actual = await board.locator(".page-preview-image > :is(img, canvas)").evaluate(el =>
          el instanceof HTMLImageElement ? [el.naturalWidth, el.naturalHeight] : [el.width, el.height]);
        return actual.every((n, i) => n === expected[i]) && actual;
      }, "full preview pixels at 100% zoom");
      console.log(JSON.stringify({ page: returnPage, zoom: "100%", previewPixels: size }));
      await page.mouse.wheel(0, Math.log(1 / .35) / .0018);
      await until(async () => Math.abs(await zoom() - .35) < .003, "restore 35% zoom");
    }

    console.log(JSON.stringify(await frame.evaluate(() => ({
      version: document.querySelector('meta[name="gameflow-extension-version"]')?.content,
      pages: document.querySelectorAll(".page-group").length, renderedNodes: document.querySelectorAll(".node-body").length,
      width: innerWidth, height: innerHeight, optimizedPreview: [...document.styleSheets].some(sheet => {
        try { return [...sheet.cssRules].some(rule => rule.cssText.includes("[data-drag-preview]")); } catch { return false; }
      })
    }))));
    if (process.env.GAMEFLOW_SWITCH_MODES) {
      const transform = await world.evaluate(el => el.style.transform);
      const results = [];
      for (const mode of ["预制体资源", "原型资源", "预制体资源", "原型资源"]) {
        const button = frame.getByRole("button", { name: mode, exact: true });
        await button.evaluate(el => el.addEventListener("click", () => {
          const start = performance.now();
          window.switchResult = new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve(Math.round(performance.now()-start)))));
        }, { capture: true, once: true }));
        await button.click();
        results.push({ mode, ms: await frame.evaluate(() => window.switchResult) });
        assert.equal(await button.getAttribute("aria-pressed"), "true");
        assert.equal(await world.evaluate(el => el.style.transform), transform);
      }
      console.log(JSON.stringify({ switches: results }));
      if (!returnPage) return;
    }
    if (returnPage) {
      const transform = await world.evaluate(el => el.style.transform);
      const count = await frame.locator(".node-body").count();
      const results = [];
      for (let i = 0; i < 3; i++) {
        await board.locator(".page-caption").dblclick();
        await frame.locator(".page-editing").waitFor();
        const back = frame.getByRole("button", { name: "总览", exact: true });
        await back.evaluate(button => {
          button.addEventListener("click", () => {
            const start = performance.now();
            let added = 0;
            const observer = new MutationObserver(records => {
              for (const record of records) for (const el of record.addedNodes) if (el instanceof Element)
                added += Number(el.matches(".node-body")) + el.querySelectorAll(".node-body").length;
            });
            observer.observe(document.querySelector(".canvas-world"), { subtree: true, childList: true });
            window.returnResult = new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => {
              observer.disconnect(); resolve({ ms: Math.round(performance.now()-start), added });
            })));
          }, { capture: true, once: true });
        });
        await back.click();
        results.push(await frame.evaluate(() => window.returnResult));
        assert.equal(await world.evaluate(el => el.style.transform), transform);
        assert.equal(await frame.locator(".node-body").count(), count);
      }
      console.log(JSON.stringify({ returnPage, results }));
      assert.ok(results.every(r => r.added === 0), "return should reuse the large overview's controls");
      return;
    }
    for (const button of ["middle", "left"]) {
      const location = await board.boundingBox();
      const x = Math.round(location.x + location.width / 2), y = Math.round(location.y + location.height / 2);
      assert.ok(x > bounds.x && x < bounds.x + bounds.width && y > bounds.y && y < bounds.y + bounds.height, JSON.stringify({bounds, location}));
      await page.mouse.move(x, y);
      await frame.evaluate(() => {
        const data = { times: [performance.now()], id: 0 };
        const tick = t => { data.times.push(t); data.id = requestAnimationFrame(tick); };
        data.id = requestAnimationFrame(tick);
        window.dragFrames = data;
      });
      const start = performance.now();
      await page.mouse.down({ button });
      const pressed = performance.now();
      await page.mouse.move(x + 150, y + 75, { steps: 40 });
      const dragged = performance.now();
      await page.mouse.up({ button });
      const result = await frame.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => {
        const data = window.dragFrames;
        cancelAnimationFrame(data.id);
        const gaps = data.times.slice(1).map((t,i) => t - data.times[i]).filter(n => n > 0).sort((a,b) => a-b);
        const rounded = fraction => Math.round(gaps[Math.ceil(gaps.length * fraction) - 1] || 0);
        resolve({ frames: gaps.length, p50ms: rounded(.5), p95ms: rounded(.95), maxMs: rounded(1) });
      }))));
      console.log(JSON.stringify({ button, downMs: Math.round(pressed-start), moveMs: Math.round(dragged-pressed),
        releaseAndSettleMs: Math.round(performance.now()-dragged), ...result }));
      const after = await board.boundingBox();
      assert.ok(Math.abs(after.x-location.x-150) <= 2 && Math.abs(after.y-location.y-75) <= 2, "drag must move the visible board");
      if (button === "left") {
        await until(async () => await frame.getByRole("button", { name: /^撤销/ }).isEnabled(), "host acknowledgement");
        await frame.getByRole("button", { name: /^撤销/ }).click();
        await until(async () => Math.abs((await board.boundingBox()).x - location.x) < 2, "native undo");
        await frame.getByRole("button", { name: /^重做/ }).click();
        await until(async () => Math.abs((await board.boundingBox()).x - after.x) < 2, "native redo");
      }
    }
  } finally {
    if (connection) {
      const cdp = await connection.newBrowserCDPSession();
      await cdp.send("Browser.close").catch(() => {});
      await connection.close();
    }
    if (proc.exitCode === null) proc.kill();
    if (path.dirname(temp) === os.tmpdir() && path.basename(temp).startsWith("gameflow-canvas-profile-")) {
      await fs.promises.rm(temp, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }).catch(() => {});
    }
  }
}
main().catch(error => { console.error(error); process.exitCode = 1; });

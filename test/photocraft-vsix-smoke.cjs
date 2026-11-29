// VS Code --extensionTestsPath entry point. Use an unpacked VSIX and a fresh --user-data-dir.
// Set GAMEFLOW_PHOTOCRAFT_CLI to the absolute path of the external PhotoCraft CLI.
const assert = require("node:assert/strict");
const { createHash } = require("node:crypto");
const { existsSync, mkdtempSync, readFileSync, rmSync } = require("node:fs");
const { tmpdir } = require("node:os");
const path = require("node:path");

exports.run = async function () {
  const vscode = require("vscode");
  const extension = vscode.extensions.getExtension("codetypess.vscode-gameflow");
  assert.ok(!existsSync(path.join(extension.extensionPath, "dist", "photocraft")), "The VSIX must exclude PhotoCraft files");
  const executable = process.env.GAMEFLOW_PHOTOCRAFT_CLI || "";
  assert.ok(path.isAbsolute(executable) && existsSync(executable), "Set GAMEFLOW_PHOTOCRAFT_CLI to the external CLI");
  const { psd } = await extension.activate();
  const bytes = readFileSync(path.join(__dirname, "../examples/psd-metadata/GameFlow-PSD-Metadata-Sample.psd"));
  const sourceHash = createHash("sha256").update(bytes).digest("hex");
  let receive, reply;
  psd.attachRenderer({
    webview: {
      onDidReceiveMessage(listener) { receive = listener; return new vscode.Disposable(() => {}); },
      postMessage(result) { reply = result; }
    },
    onDidDispose() {}
  }, () => bytes);

  const isolated = mkdtempSync(path.join(tmpdir(), "gameflow-cli-host-"));
  const original = { LOCALAPPDATA: process.env.LOCALAPPDATA, ProgramFiles: process.env.ProgramFiles, PATH: process.env.PATH };
  const config = vscode.workspace.getConfiguration("gameflow");
  assert.equal(config.get("photoCraftCliPath"), "", "Run with a fresh VS Code test profile");
  const isolatedPath = process.platform === "win32" ? path.join(process.env.SystemRoot, "System32") : isolated;
  // Layer 17 is the fixture's button group, containing text and a background.
  async function request(type, requestId = type) {
    await receive({ type, requestId, keys: [17], sourceHash });
    assert.equal(reply?.requestId, requestId);
    return reply;
  }
  function validatePng(result) {
    assert.ifError(result.error);
    assert.match(result.image, /^data:image\/png;base64,/);
    const png = Buffer.from(result.image.split(",")[1], "base64");
    assert.equal(png.subarray(0, 8).toString("hex"), "89504e470d0a1a0a");
    assert.deepEqual([png.readUInt32BE(16), png.readUInt32BE(20)], [960, 640]);
    return png;
  }
  try {
    Object.assign(process.env, { LOCALAPPDATA: isolated, ProgramFiles: isolated, PATH: isolatedPath });
    const missingCli = await request("psdRenderSlice", "missing");
    assert.match(missingCli.error, /单独安装.*gameflow\.photoCraftCliPath/);

    await config.update("photoCraftCliPath", executable, vscode.ConfigurationTarget.Global);
    const slice = validatePng(await request("psdRenderSlice"));
    const visibility = validatePng(await request("psdRenderVisibility"));
    assert.ok(!slice.equals(visibility), "isolated button and visibility preview must differ");

    process.env.PATH = [path.dirname(executable), isolatedPath].join(path.delimiter);
    const missing = process.platform === "win32" ? "missing.exe" : "missing";
    await config.update("photoCraftCliPath", path.join(isolated, missing), vscode.ConfigurationTarget.Global);
    assert.match((await request("psdRenderSlice", "override")).error, /gameflow\.photoCraftCliPath/);
    await config.update("photoCraftCliPath", undefined, vscode.ConfigurationTarget.Global);
    validatePng(await request("psdRenderSlice", "path"));
    console.log("PASS external PhotoCraft discovery, slice and visibility preview from slim VSIX");
  } finally {
    for (const [name, value] of Object.entries(original)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
    await config.update("photoCraftCliPath", undefined, vscode.ConfigurationTarget.Global);
    rmSync(isolated, { recursive: true, force: true });
  }
};

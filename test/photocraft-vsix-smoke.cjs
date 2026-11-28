// VS Code --extensionTestsPath entry point. Use an unpacked VSIX and a fresh --user-data-dir.
const assert = require("node:assert/strict");
const { createHash } = require("node:crypto");
const { mkdtempSync, readFileSync } = require("node:fs");
const { tmpdir } = require("node:os");
const path = require("node:path");

exports.run = async function () {
  const vscode = require("vscode");
  const extension = vscode.extensions.getExtension("codetypess.vscode-gameflow");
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
  try {
    Object.assign(process.env, { LOCALAPPDATA: isolated, ProgramFiles: isolated, PATH: path.join(process.env.SystemRoot, "System32") });
    const results = [];
    for (const type of ["psdRenderSlice", "psdRenderVisibility"]) {
      // Layer 17 is the fixture's button group, containing text and a background.
      await receive({ type, requestId: type, keys: [17], sourceHash });
      assert.equal(reply?.requestId, type);
      assert.ifError(reply.error);
      assert.match(reply.image, /^data:image\/png;base64,/);
      const png = Buffer.from(reply.image.split(",")[1], "base64");
      assert.equal(png.subarray(0, 8).toString("hex"), "89504e470d0a1a0a");
      assert.deepEqual([png.readUInt32BE(16), png.readUInt32BE(20)], [960, 640]);
      results.push(png);
    }
    assert.ok(!results[0].equals(results[1]), "isolated button and visibility preview must differ");
    await config.update("photoCraftCliPath", path.join(isolated, "missing.exe"), vscode.ConfigurationTarget.Global);
    await receive({ type: "psdRenderSlice", requestId: "override", keys: [17], sourceHash });
    assert.equal(reply.requestId, "override");
    assert.match(reply.error, /gameflow\.photoCraftCliPath/);
    console.log("PASS packaged PhotoCraft slice, visibility preview and explicit override");
  } finally {
    Object.assign(process.env, original);
    await config.update("photoCraftCliPath", undefined, vscode.ConfigurationTarget.Global);
  }
};

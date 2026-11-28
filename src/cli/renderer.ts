import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import * as fs from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import * as path from "node:path";
import { renderPhotoCraft } from "../photocraft-render";
import type { ArtifactJob, ArtifactResult } from "../../shared/artifact-job";

function browserExecutable() {
  if (process.env.GAMEFLOW_BROWSER) return process.env.GAMEFLOW_BROWSER;
  const roots = [process.env.ProgramFiles, process.env["ProgramFiles(x86)"], process.env.LOCALAPPDATA].filter(Boolean) as string[];
  const candidates = [
    ...roots.flatMap(root => ["Microsoft/Edge/Application/msedge.exe", "Google/Chrome/Application/chrome.exe"].map(name => path.join(root, name))),
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
    "/usr/bin/chromium", "/usr/bin/google-chrome", "/usr/bin/chromium-browser", "/usr/bin/microsoft-edge"
  ];
  const found = candidates.find(existsSync);
  if (!found) throw new Error("像素渲染需要 Edge 或 Chrome，可用 GAMEFLOW_BROWSER 指定可执行文件。");
  return found;
}

export async function render(job: ArtifactJob): Promise<ArtifactResult> {
  const executable = browserExecutable();
  const root = path.join(__dirname, "webview");
  const profile = await fs.mkdtemp(path.join(tmpdir(), "gameflow-render-"));
  const prefix = "/" + randomUUID() + "/";
  let finish!: (result: ArtifactResult) => void, fail!: (error: Error) => void;
  const result = new Promise<ArtifactResult>((resolve, reject) => { finish = resolve; fail = reject; });
  const server = createServer(async (req, res) => {
    try {
      const url = req.url ?? "";
      if (!url.startsWith(prefix)) { res.writeHead(404).end(); return; }
      const name = url.slice(prefix.length);
      if (req.method === "GET" && name === "input") { res.setHeader("Content-Type", "application/json"); res.end(JSON.stringify(job)); return; }
      if (req.method === "GET" && (name === "artifacts.html" || /^assets\/[\w.-]+\.(js|css)$/.test(name))) {
        res.setHeader("Content-Type", name.endsWith(".js") ? "text/javascript" : name.endsWith(".css") ? "text/css" : "text/html");
        res.setHeader("Content-Security-Policy", "default-src 'none'; script-src 'self'; worker-src blob:; style-src 'self' 'unsafe-inline'; img-src data: blob:; connect-src 'self'");
        res.end(await fs.readFile(path.join(root, name))); return;
      }
      if (req.method !== "POST" || !["result","photocraft"].includes(name) || req.headers.origin !== "http://" + req.headers.host) {
        res.writeHead(403).end(); return;
      }
      const chunks: Buffer[] = [];
      let length = 0;
      for await (const chunk of req) {
        length += chunk.length;
        if (length > 192 * 1024 * 1024) throw new Error("渲染结果超过 192 MB。");
        chunks.push(chunk);
      }
      const data = JSON.parse(Buffer.concat(chunks).toString("utf8"));
      if (name === "photocraft") {
        if (!job.psd || !Number.isInteger(data.key)) throw new Error("无效的切图请求。");
        try { res.end(JSON.stringify({ image: await renderPhotoCraft(Buffer.from(job.psd.bytes,"base64"), [data.key], process.env.GAMEFLOW_PHOTOCRAFT || "") })); }
        catch (error) { res.end(JSON.stringify({error:String(error)})); }
        return;
      }
      res.end("ok");
      if (data.error) fail(new Error(data.error)); else finish(data);
    } catch (error) { res.writeHead(500).end(); fail(error as Error); }
  });
  let child: ReturnType<typeof spawn> | undefined;
  const timer = setTimeout(() => fail(new Error("画板渲染超时。")), 180000);
  try {
    await new Promise<void>((resolve, reject) => { server.once("error", reject); server.listen(0, "127.0.0.1", resolve); });
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("无法启动本地渲染器。");
    child = spawn(executable, ["--headless", "--no-first-run", "--disable-background-networking", "--disable-extensions",
      "--user-data-dir=" + profile, "http://127.0.0.1:" + address.port + prefix + "artifacts.html"], { windowsHide: true, stdio: "ignore" });
    child.once("error", fail);
    child.once("exit", code => fail(new Error("浏览器提前退出 " + code)));
    return await result;
  } finally {
    clearTimeout(timer);
    server.closeAllConnections();
    server.close();
    if (child && child.exitCode === null && child.pid) {
      const closed = new Promise<void>(resolve => child!.once("close", () => resolve()));
      child.kill();
      await closed;
    }
    await fs.rm(profile, { recursive: true, force: true, maxRetries: 8, retryDelay: 150 });
  }
}

import { execFile } from "node:child_process";
import { constants } from "node:fs";
import { access } from "node:fs/promises";
import { delimiter, dirname, isAbsolute, join, relative, sep } from "node:path";
import { promisify } from "node:util";
import type { CanvasVersionControl } from "../shared/protocol";

const runFile = promisify(execFile);

async function executable(tool: CanvasVersionControl) {
  const name = process.platform === "win32" ? tool + ".exe" : tool;
  for (const entry of (process.env.PATH ?? "").split(delimiter)) {
    const directory = entry.replace(/^"|"$/g, "");
    if (!isAbsolute(directory)) continue;
    const file = join(directory, name);
    try {
      await access(file, constants.X_OK);
      return file;
    } catch { /* Try the next PATH directory. */ }
  }
  throw new Error(`扩展宿主的 PATH 中找不到 ${name}。`);
}

async function run(tool: CanvasVersionControl, cwd: string, args: string[]) {
  const env = { ...process.env, GIT_OPTIONAL_LOCKS: "0", GIT_TERMINAL_PROMPT: "0", GIT_NO_LAZY_FETCH: "1" } as NodeJS.ProcessEnv;
  if (tool === "git") {
    // A VS Code extension host on Windows can drop empty environment values.
    // Git requires a value entry for each inherited config key, even when empty.
    for (const key of Object.keys(env)) {
      const index = /^GIT_CONFIG_KEY_(\d+)$/.exec(key)?.[1];
      if (index !== undefined && Number(index) < Number(env.GIT_CONFIG_COUNT)) {
        const value = "GIT_CONFIG_VALUE_" + index;
        env[value] = process.env[value] ?? "";
      }
    }
  }
  const { stdout } = await runFile(await executable(tool), tool === "svn" ? ["--non-interactive", ...args] : args, {
    cwd,
    encoding: "utf8",
    timeout: 10_000,
    maxBuffer: 64 * 1024 * 1024,
    windowsHide: true,
    env,
  });
  return stdout;
}

function exitCode(error: unknown) {
  return (error as { code?: string | number } | undefined)?.code;
}

async function gitLocation(file: string) {
  const root = (await run("git", dirname(file), ["rev-parse", "--show-toplevel"])).trimEnd();
  const path = relative(root, file).split(sep).join("/");
  if (!path || path === ".." || path.startsWith("../") || isAbsolute(path)) return;
  try {
    await run("git", root, ["check-ignore", "--quiet", "--", "./" + path]);
    return;
  } catch (error) {
    if (exitCode(error) !== 1) throw error;
  }
  return { root, path };
}

async function svnStatus(file: string) {
  // An empty peg revision makes names containing @ literal.
  const status = await run("svn", dirname(file), ["status", "--xml", "--verbose", "--no-ignore", "--depth", "empty", "--", file + "@"]);
  const attributes = status.match(/<wc-status\s+([^>]+)>/)?.[1];
  const item = attributes?.match(/\bitem="([^"]+)"/)?.[1];
  if (!item || item === "ignored" || item === "none" || item === "external") return;
  const copied = attributes?.includes('copied="true"');
  return { hasBase: item !== "unversioned" && (item !== "added" || copied) };
}

export async function canvasVersionControls(file: string): Promise<CanvasVersionControl[]> {
  const [git, svn] = await Promise.allSettled([gitLocation(file), svnStatus(file)]);
  const repositories: CanvasVersionControl[] = [];
  if (git.status === "fulfilled" && git.value) repositories.push("git");
  if (svn.status === "fulfilled" && svn.value) repositories.push("svn");
  return repositories;
}

export async function readCanvasVersion(file: string, repository: CanvasVersionControl): Promise<string | undefined> {
  if (repository === "svn") {
    const status = await svnStatus(file);
    if (!status) throw new Error("当前原型文件不在可用的 SVN 工作副本中。");
    if (!status.hasBase) return;
    return run("svn", dirname(file), ["cat", "--ignore-keywords", "-r", "BASE", "--", file + "@"]);
  }

  const location = await gitLocation(file);
  if (!location) throw new Error("当前原型文件不在可用的 Git 工作副本中。");
  const { root, path } = location;
  let head: string;
  try {
    head = (await run("git", root, ["rev-parse", "--verify", "--quiet", "HEAD"])).trim();
  } catch (error) {
    if (exitCode(error) === 1) return; // Repository with no commits yet.
    throw error;
  }
  const entry = await run("git", root, ["--literal-pathspecs", "ls-tree", "-z", head, "--", path]);
  if (!entry) return;
  const blob = entry.match(/^100(?:644|755) blob ([a-f0-9]+)\t/)?.[1];
  if (!blob) throw new Error("Git HEAD 中的原型路径不是普通文件。");
  return run("git", root, ["cat-file", "blob", blob]);
}

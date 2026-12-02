import { mkdir, readFile, readdir, rename, stat, unlink, writeFile } from "node:fs/promises";
import { randomUUID, createHash } from "node:crypto";
import { join } from "node:path";

const maxBytes = 256 * 1024 * 1024;
let lastSweep = 0, bytesSinceSweep = 0;
async function trim(directory: string) {
  if (Date.now() - lastSweep < 60000 && bytesSinceSweep < 16 * 1024 * 1024) return;
  lastSweep = Date.now();
  bytesSinceSweep = 0;
  const files = [];
  for (const name of await readdir(directory)) {
    if (!/^[a-f0-9]{64}(?:\.grid)?\.png$/.test(name)) continue;
    const path = join(directory, name), info = await stat(path).catch(() => undefined);
    if (info) files.push({ path, bytes: info.size, time: info.mtimeMs });
  }
  let total = files.reduce((n, file) => n + file.bytes, 0);
  for (const file of files.sort((a, b) => a.time - b.time)) {
    if (total <= maxBytes) break;
    await unlink(file.path).catch(() => {});
    total -= file.bytes;
  }
}

let generation = "0";
let mutations: Promise<unknown> = Promise.resolve();
export const previewCacheGeneration = () => generation;

export function clearPagePreviews(storage: string) {
  const directory = join(storage, "page-previews");
  const clear = mutations.then(async () => {
    const names = await readdir(directory).catch((error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") return [];
      throw error;
    });
    for (const name of names) {
      if (/^[a-f0-9]{64}(?:\.grid)?\.png(?:\.[a-f0-9-]+\.tmp)?$/.test(name)) await unlink(join(directory, name));
    }
    generation = randomUUID();
    lastSweep = bytesSinceSweep = 0;
    return generation;
  });
  mutations = clear.catch(() => {});
  return clear;
}

export function pagePreviewCache(storage: string, documentUri: string, digest: string, png?: string, epoch = "0", checkerboard = false) {
  const run = () => epoch === generation ? accessPreview(storage, documentUri, digest, png, checkerboard) : undefined;
  const result = mutations.then(run);
  if (png !== undefined) mutations = result.catch(() => {});
  return result;
}

async function accessPreview(storage: string, documentUri: string, digest: string, png: string | undefined, checkerboard: boolean) {
  const directory = join(storage, "page-previews");
  const name = createHash("sha256").update(documentUri).update("\0").update(digest).digest("hex");
  const pathFor = (grid: boolean) => join(directory, name + (grid ? ".grid.png" : ".png"));
  const file = pathFor(checkerboard);
  try {
    if (png === undefined) {
      for (const grid of [false, true]) {
        const path = pathFor(grid);
        const info = await stat(path).catch(() => undefined);
        if (info && info.size <= 12 * 1024 * 1024) return { png: (await readFile(path)).toString("base64"), checkerboard: grid };
      }
      return;
    }
    const bytes = Buffer.from(png, "base64");
    await mkdir(directory, { recursive: true });
    const temporary = file + "." + randomUUID() + ".tmp";
    try { await writeFile(temporary, bytes); await rename(temporary, file); }
    finally { await unlink(temporary).catch(() => {}); }
    await unlink(pathFor(!checkerboard)).catch(() => {});
    bytesSinceSweep += bytes.length;
    await trim(directory).catch(() => {});
  } catch { /* A missing, full or read-only cache falls back to normal rendering. */ }
  return undefined;
}

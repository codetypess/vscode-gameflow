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
    if (!/^[a-f0-9]{64}\.png$/.test(name)) continue;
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

export async function pagePreviewCache(storage: string, documentUri: string, digest: string, png?: string) {
  const directory = join(storage, "page-previews");
  const name = createHash("sha256").update(documentUri).update("\0").update(digest).digest("hex");
  const file = join(directory, name + ".png");
  try {
    if (png === undefined) {
      if ((await stat(file)).size > 12 * 1024 * 1024) return;
      return (await readFile(file)).toString("base64");
    }
    const bytes = Buffer.from(png, "base64");
    await mkdir(directory, { recursive: true });
    const temporary = file + "." + randomUUID() + ".tmp";
    try { await writeFile(temporary, bytes); await rename(temporary, file); }
    finally { await unlink(temporary).catch(() => {}); }
    bytesSinceSweep += bytes.length;
    void trim(directory).catch(() => {});
  } catch { /* A missing, full or read-only cache falls back to normal rendering. */ }
  return undefined;
}

import { createHash, randomUUID } from "node:crypto";
import { constants } from "node:fs";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import type { ResourceDirectory } from "../../shared/psd-export-directory";

export const codec = {
  hash: async (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex"),
  decode: (value: string) => Buffer.from(value, "base64")
};
const missing = (error: unknown) => (error as NodeJS.ErrnoException).code === "ENOENT";
async function readDisk(file: string) {
  try { return await fs.readFile(file); }
  catch (error) { if (missing(error)) return null; throw error; }
}
function same(a: Buffer | null, b: Buffer | null) { return a === b || !!a && !!b && a.equals(b); }

async function replace(file: string, data: Buffer | null, create = false) {
  if (data === null) { await fs.unlink(file); return; }
  const temp = path.join(path.dirname(file), ".gameflow-" + randomUUID() + ".tmp");
  try {
    await fs.writeFile(temp, data, { flag: "wx" });
    if (create) await fs.copyFile(temp, file, constants.COPYFILE_EXCL);
    else await fs.rename(temp, file);
  } finally { await fs.rm(temp, { force: true }); }
}

// Keep the shared exporters' preflight and rollback inside one transaction with the canvas edit.
export class ArtifactFiles {
  private originals = new Map<string, Buffer | null>();
  private writes = new Map<string, Buffer | null>();
  async read(file: string) {
    file = path.resolve(file);
    if (this.writes.has(file)) return this.writes.get(file)!;
    if (!this.originals.has(file)) this.originals.set(file, await readDisk(file));
    return this.originals.get(file)!;
  }
  async required(file: string) {
    const value = await this.read(file);
    if (!value) throw new Error("找不到文件 " + file);
    return value;
  }
  async put(file: string, data: Uint8Array | string | null, overwrite = true) {
    file = path.resolve(file);
    if (await this.read(file) && !overwrite) throw new Error("输出已存在 " + file);
    this.writes.set(file, data === null ? null : Buffer.from(data));
  }
  directory(root: string): ResourceDirectory {
    const target = (name = "") => {
      const file = path.resolve(root, name);
      const rel = path.relative(root, file);
      if (rel === ".." || rel.startsWith(".." + path.sep) || path.isAbsolute(rel)) throw new Error("资源路径超出根目录 " + name);
      return file;
    };
    return {
      list: async folder => {
        const dir = target(folder);
        let names: string[] = [];
        try { names = await fs.readdir(dir); } catch (error) { if (!missing(error)) throw error; }
        const found = new Set(names);
        for (const [file, bytes] of this.writes) if (path.dirname(file) === dir) {
          if (bytes) found.add(path.basename(file)); else found.delete(path.basename(file));
        }
        return [...found];
      },
      mkdir: async () => {}, // Parent directories are created at commit time.
      read: name => this.read(target(name)),
      write: (name, bytes) => this.put(target(name), bytes),
      remove: name => this.put(target(name), null)
    };
  }
  async commit() {
    const changed = [...this.writes.keys()].filter(file => !same(this.writes.get(file)!, this.originals.get(file)!)).sort();
    if (!changed.length) return [];
    const locked: string[] = [], applied: string[] = [];
    const check = async (file: string) => {
      if (!same(await readDisk(file), this.originals.get(file)!)) throw new Error("文件已变化，请重新执行 " + file);
    };
    try {
      for (const file of changed) {
        await fs.mkdir(path.dirname(file), { recursive: true });
        const lock = file + ".gameflow-cli.lock";
        await fs.writeFile(lock, String(process.pid), { flag: "wx" });
        locked.push(lock);
      }
      for (const file of this.originals.keys()) await check(file);
      for (const file of changed) {
        await check(file);
        await replace(file, this.writes.get(file)!, this.originals.get(file) === null);
        applied.push(file);
      }
      return changed;
    } catch (error) {
      for (const file of applied.reverse()) {
        if (same(await readDisk(file), this.writes.get(file)!)) await replace(file, this.originals.get(file)!);
      }
      throw error;
    } finally {
      await Promise.all(locked.map(file => fs.rm(file, { force: true })));
    }
  }
}

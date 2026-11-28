const { createHash } = require("node:crypto");
const { createWriteStream, existsSync } = require("node:fs");
const { mkdir, mkdtemp, readFile, rename, rm, writeFile } = require("node:fs/promises");
const path = require("node:path");
const { pipeline } = require("node:stream/promises");
const yauzl = require("yauzl");

const version = "0.23.1";
const filename = `photocraft-${version}-windows-x64-portable.zip`;
const release = `https://github.com/storytold/photocraft/releases/download/v${version}/${filename}`;
const sha256 = "6317e764ecfa804227c38079311bea489283ab383ef040c81ef2fd6d86bd60b1";
const dist = path.resolve(__dirname, "../dist");
const cache = path.join(dist, filename);
const destination = path.join(dist, "photocraft", "win32-x64");

async function download() {
  console.log(`Downloading ${release}`);
  const response = await fetch(release);
  if (!response.ok) throw new Error(`PhotoCraft download failed (HTTP ${response.status})`);
  return Buffer.from(await response.arrayBuffer());
}

async function prepare() {
  await mkdir(destination, { recursive: true });
  const cached = existsSync(cache);
  const bytes = cached ? await readFile(cache) : await download();
  if (createHash("sha256").update(bytes).digest("hex") !== sha256) {
    throw new Error(`PhotoCraft SHA-256 mismatch. Replace ${cache} with the official ${filename}.`);
  }
  const staging = await mkdtemp(path.join(dist, ".photocraft-"));
  try {
    if (!cached) {
      const downloaded = path.join(staging, filename);
      await writeFile(downloaded, bytes);
      await rename(downloaded, cache);
    }
    const archive = await yauzl.fromBufferPromise(bytes);
    for await (const entry of archive.eachEntry()) {
      if (!/^(photocraft-cli\.exe|LICENSE-(APACHE|MIT)|NOTICE|ATTRIBUTION\.md|OFL-[\w-]+\.txt)$/.test(entry.fileName)) continue;
      const file = path.join(staging, entry.fileName);
      await pipeline(await archive.openReadStreamPromise(entry), createWriteStream(file));
      await rename(file, path.join(destination, entry.fileName));
    }
    console.log(`Prepared PhotoCraft CLI ${version} for Windows x64`);
  } finally {
    await rm(staging, { recursive: true, force: true });
  }
}

prepare().catch(error => { console.error(error); process.exitCode = 1; });

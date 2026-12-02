import * as vscode from "vscode";
import { posix } from "node:path";
import { parsePsdBinary } from "../shared/psd-binary";
import { createPsdStructure } from "../shared/psd-structure";
import { applySidecar, sidecarName } from "../shared/psd-meta";
import { availablePsdImportName, psdImportSidecar } from "../shared/psd-import-copy";
import type { PagePsdBinding } from "../shared/model";
import { atomicWrite } from "./psd-file-io";
import { bytesHash } from "./psd-document-model";

const maxPsdBytes = 32 * 1024 * 1024;
const fileExists = (error: unknown) => error instanceof vscode.FileSystemError && error.code === "FileExists";

export async function readPsdForImport(uri: vscode.Uri) {
  if (!/\.psd$/i.test(uri.path)) throw new Error("请选择 .psd 文件。");
  if ((await vscode.workspace.fs.stat(uri)).size > maxPsdBytes) throw new Error("当前支持不超过 32 MB 的 PSD。");
  const bytes = await vscode.workspace.fs.readFile(uri);
  if (bytes.length > maxPsdBytes) throw new Error("当前支持不超过 32 MB 的 PSD。");
  return bytes;
}

export async function persistPsdImport(owner: vscode.Uri, input: vscode.Uri, expectedHash: string,
  apply: (binding: PagePsdBinding) => Promise<void>): Promise<PagePsdBinding> {
  const bytes = await readPsdForImport(input);
  if (bytesHash(bytes) !== expectedHash) throw new Error("源 PSD 在导入期间已变化，请重新选择。");
  const originalName = posix.basename(input.path);
  let asset = createPsdStructure(parsePsdBinary(bytes), originalName, expectedHash);
  const configUri = vscode.Uri.joinPath(input, "..", sidecarName(originalName));
  let originalConfig: Uint8Array | undefined;
  try {
    if ((await vscode.workspace.fs.stat(configUri)).size > 1024 * 1024) throw new Error("PSD 配置超过 1 MB。");
    originalConfig = await vscode.workspace.fs.readFile(configUri);
  } catch (error) {
    if (!(error instanceof vscode.FileSystemError && error.code === "FileNotFound")) throw error;
  }
  if (originalConfig) {
    if (originalConfig.length > 1024 * 1024) throw new Error("PSD 配置超过 1 MB。");
    asset = applySidecar(asset, JSON.parse(new TextDecoder().decode(originalConfig)));
  }

  const folder = vscode.Uri.joinPath(owner, "..");
  const occupied = (await vscode.workspace.fs.readDirectory(folder)).map(([name]) => name);
  for (;;) {
    const source = availablePsdImportName(originalName, occupied);
    const configName = sidecarName(source);
    const config = psdImportSidecar(asset, source);
    const created = new Map<vscode.Uri, string>();
    const put = async (name: string, content: Uint8Array) => {
      const destination = vscode.Uri.joinPath(folder, name);
      await atomicWrite(destination, content, undefined, false);
      created.set(destination, bytesHash(content));
    };
    const binding = { source, documentId: asset.documentId };
    let savingFiles = true;
    try {
      await put(configName, config);
      await put(source, bytes);
      savingFiles = false;
      await apply(binding);
      return binding;
    } catch (error) {
      for (const [uri, hash] of created) {
        try {
          if (bytesHash(await vscode.workspace.fs.readFile(uri)) === hash) await vscode.workspace.fs.delete(uri);
        } catch (cleanup) {
          if (!(cleanup instanceof vscode.FileSystemError && cleanup.code === "FileNotFound"))
            throw new Error(`导入失败，无法移除副本 ${posix.basename(uri.path)}：${String(cleanup)}`);
        }
      }
      if (!savingFiles || !fileExists(error)) throw error;
      occupied.push(source);
    }
  }
}

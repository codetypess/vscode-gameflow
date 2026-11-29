import * as vscode from "vscode";
import { isCustomImagePath, MAX_CUSTOM_IMAGE_BYTES, type CustomImageReader } from "../shared/custom-images";

export function customImageReader(root: vscode.Uri): CustomImageReader {
  async function checked(path: string, directory: boolean) {
    let uri = root;
    const parts = path ? path.split("/") : [];
    for (let i = -1; i < parts.length; i++) {
      if (i >= 0) uri = vscode.Uri.joinPath(uri, parts[i]);
      const stat = await vscode.workspace.fs.stat(uri);
      const folder = i < parts.length - 1 || directory;
      if (stat.type & vscode.FileType.SymbolicLink || !(stat.type & (folder ? vscode.FileType.Directory : vscode.FileType.File))) throw new Error("自定义图片路径不是有效文件或目录，不能使用符号链接。");
      if (!folder && stat.size > MAX_CUSTOM_IMAGE_BYTES) throw new Error("自定义图片不能超过 5 MB。");
    }
    return uri;
  }
  return {
    async list(path) {
      return (await vscode.workspace.fs.readDirectory(await checked(path, true))).map(([name, type]) => ({ name,
        kind: type & vscode.FileType.SymbolicLink ? "skip" : type & vscode.FileType.Directory ? "directory" : type & vscode.FileType.File ? "file" : "skip" }));
    },
    async read(path) {
      if (!isCustomImagePath(path)) throw new Error("自定义图片相对路径无效。");
      const bytes = await vscode.workspace.fs.readFile(await checked(path, false));
      if (!bytes.length || bytes.length > MAX_CUSTOM_IMAGE_BYTES) throw new Error("自定义图片为空或超过 5 MB。");
      return bytes;
    }
  };
}

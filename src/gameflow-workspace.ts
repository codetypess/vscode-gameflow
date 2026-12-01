import { posix, win32 } from "node:path";
import * as vscode from "vscode";
import { isDesignSize, readExportSettings, type DesignSize, type StoredExportSettings } from "../shared/workbench-settings";
import { atomicWrite } from "./psd-file-io";

export const WORKSPACE_SUFFIX = ".gameflow-workspace";
export const workspaceFilters = { "GameFlow 项目": ["gameflow-workspace"] };
export interface ProjectSettings extends StoredExportSettings { designSize?: DesignSize }

function checkRelative(value: string) {
  if (!value || value.length > 8192 || /[\\\x00-\x1f]/.test(value) || win32.isAbsolute(value) || /^[a-z][a-z0-9+.-]*:/i.test(value)) {
    throw new Error("导出根目录必须是相对于 GameFlow 项目文件的路径。");
  }
}

function windowsPath(uri: vscode.Uri) {
  if (/^\/[a-z]:(?:\/|$)/i.test(uri.path)) return uri.path.slice(1);
  if (uri.scheme === "file" && uri.authority) return `//${uri.authority}${uri.path}`;
}

function windowsVolume(path: string) {
  return win32.parse(path).root.replace(/\/$/, "").toLowerCase();
}

export function relativeRoot(project: vscode.Uri, root: vscode.Uri): string {
  if (project.scheme !== root.scheme || project.authority !== root.authority || root.query || root.fragment) {
    throw new Error("导出根目录与 GameFlow 项目必须位于同一文件系统。");
  }
  const from = windowsPath(project), to = windowsPath(root);
  let value: string;
  if (from || to) {
    if (!from || !to || windowsVolume(from) !== windowsVolume(to)) {
      throw new Error("导出根目录与 GameFlow 项目必须位于同一磁盘或共享目录。");
    }
    value = win32.relative(win32.dirname(from), to).replaceAll("\\", "/");
  } else {
    value = posix.relative(posix.dirname(project.path), root.path);
  }
  value ||= ".";
  checkRelative(value);
  return value;
}

export function resolveRoot(project: vscode.Uri, value: string): vscode.Uri {
  checkRelative(value);
  const windows = windowsPath(project);
  if (!windows) return vscode.Uri.joinPath(project, "..", value);
  const absolute = win32.resolve(win32.dirname(windows), value).replaceAll("\\", "/");
  const path = absolute.startsWith("//") ? absolute.slice(2 + project.authority.length) : "/" + absolute;
  return project.with({ path });
}

function validateProjectSettings(value: unknown): ProjectSettings {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("GameFlow 项目设置无效。");
  const { designSize, ...roots } = value as Record<string, unknown>;
  const settings = readExportSettings(roots);
  if (settings.resources !== undefined) checkRelative(settings.resources);
  if (settings.prefabs !== undefined) checkRelative(settings.prefabs);
  if (designSize === undefined) return settings;
  if (!isDesignSize(designSize)) throw new Error("设计尺寸的宽和高须为正整数。");
  return { ...settings, designSize };
}

export async function readProject(project: vscode.Uri) {
  if (!project.path.toLowerCase().endsWith(WORKSPACE_SUFFIX)) throw new Error("请选择 .gameflow-workspace 项目文件。");
  try {
    const bytes = await vscode.workspace.fs.readFile(project);
    const settings = validateProjectSettings(JSON.parse(new TextDecoder().decode(bytes)));
    return { settings, bytes };
  } catch (error) {
    throw new Error(`无法读取 GameFlow 项目 ${project.fsPath}：${error instanceof Error ? error.message : error}`);
  }
}

export async function writeProject(project: vscode.Uri, settings: ProjectSettings, previous?: Uint8Array, overwrite = true) {
  const bytes = Buffer.from(JSON.stringify(validateProjectSettings(settings), null, 2) + "\n");
  await atomicWrite(project, bytes, async () => {
    if (vscode.workspace.textDocuments.some(doc => doc.isDirty && doc.uri.toString() === project.toString())) {
      throw new Error("GameFlow 项目文件有未保存的修改，请先保存。");
    }
    if (previous && !Buffer.from(previous).equals(await vscode.workspace.fs.readFile(project))) {
      throw new Error("GameFlow 项目文件已变化，请重试。");
    }
  }, overwrite);
}

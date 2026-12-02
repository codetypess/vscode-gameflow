import type { PanelMode, PanelWidths } from "./panel-width";
import { customImageMime, isCustomImagePath } from "./custom-images";

export type ExportDirectoryKind = "resources" | "prefabs";
export type SettingsDirectoryKind = ExportDirectoryKind | "customImages";
export interface DesignSize { width: number; height: number }
export const DEFAULT_DESIGN_SIZE: Readonly<DesignSize> = { width: 750, height: 1334 };
export const DESIGN_SIZE_KEY = "gameflow.designSize";

export function isDesignSize(value: unknown): value is DesignSize {
  if (!value || typeof value !== "object" || Array.isArray(value) || Object.keys(value).length !== 2) return false;
  const { width, height } = value as Record<string, unknown>;
  return typeof width === "number" && Number.isSafeInteger(width) && width > 0 &&
    typeof height === "number" && Number.isSafeInteger(height) && height > 0;
}

export interface ForegroundImage { name: string; dataUri: string; size?: number; mtime?: number }
export const FOREGROUND_IMAGE_KEY = "gameflow.foregroundImage";
export const MAX_FOREGROUND_IMAGE_BYTES = 3 * 1024 * 1024;

export function isForegroundImage(value: unknown): value is ForegroundImage {
  if (!value || typeof value !== "object" || Array.isArray(value) || Object.keys(value).some(key => !["name", "dataUri", "size", "mtime"].includes(key))) return false;
  const { name, dataUri, size, mtime } = value as Record<string, unknown>;
  if (!isCustomImagePath(name) || name.includes("/") || typeof dataUri !== "string") return false;
  const prefix = `data:${customImageMime(name)};base64,`;
  if (!dataUri.startsWith(prefix) || dataUri.length > prefix.length + MAX_FOREGROUND_IMAGE_BYTES / 3 * 4) return false;
  const base64 = dataUri.slice(prefix.length);
  if (base64.length % 4 !== 0 || !/^[A-Za-z0-9+/]+={0,2}$/.test(base64)) return false;
  const bytes = base64.length / 4 * 3 - (base64.endsWith("==") ? 2 : base64.endsWith("=") ? 1 : 0);
  return size === undefined && mtime === undefined || size === bytes && typeof mtime === "number" && Number.isFinite(mtime);
}

export interface WorkbenchSettings { projectFile?: string; designSize?: DesignSize; foregroundImage?: ForegroundImage & { source?: string }; foregroundImageError?: string; resourceDirectory?: string; prefabDirectory?: string; customImageDirectory?: string; panelWidths?: Record<PanelMode, PanelWidths> }
export interface StoredExportSettings { version: 1; resources?: string; prefabs?: string }
export const EXPORT_SETTINGS_KEY = "gameflow.workbenchExportSettings";
export const LEGACY_RESOURCE_DIRECTORY_KEY = "gameflow.psdExportDirectory";

export function readExportSettings(value: unknown, legacy?: string): StoredExportSettings {
  if (value === undefined) return { version: 1, ...(legacy ? { resources: legacy } : {}) };
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("工作台导出目录设置无效。");
  const settings = value as Record<string, unknown>;
  if (settings.version !== 1 || Object.keys(settings).some(key => !["version", "resources", "prefabs"].includes(key)) || [settings.resources, settings.prefabs].some(path => path !== undefined && (typeof path !== "string" || !path || path.length > 8192))) throw new Error("工作台导出目录设置无效。");
  return { ...settings } as unknown as StoredExportSettings;
}
export type WorkbenchSettingsAction =
  | { action: "clearPreviews" | "read" | "createProject" | "openProject" | "chooseForegroundImage" }
  | { action: "setDesignSize"; designSize: DesignSize; projectFile?: string }
  | { action: "setForegroundImage"; image: ForegroundImage | null }
  | { action: "choose" | "clear" | "reveal"; directory: SettingsDirectoryKind }
  | { action: "listCustomImages" }
  | { action: "readCustomImage"; path: string };
export type WorkbenchSettingsRequest = { type: "workbenchSettings"; requestId: string } & WorkbenchSettingsAction;
export interface WorkbenchSettingsResult {
  type: "workbenchSettingsResult"; requestId?: string; settings: WorkbenchSettings; cancelled?: boolean; error?: string;
  images?: string[]; image?: { path: string; dataUri: string };
}
export function isWorkbenchSettingsRequest(raw: unknown): raw is WorkbenchSettingsRequest {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return false;
  const message = raw as Record<string, unknown>;
  if (message.type !== "workbenchSettings" || typeof message.requestId !== "string" || !message.requestId.length || message.requestId.length > 80) return false;
  if (message.action === "setDesignSize") {
    return Object.keys(message).every(key => ["type", "requestId", "action", "designSize", "projectFile"].includes(key)) &&
      isDesignSize(message.designSize) && (message.projectFile === undefined || typeof message.projectFile === "string");
  }
  if (message.action === "setForegroundImage") {
    return Object.keys(message).every(key => ["type", "requestId", "action", "image"].includes(key)) &&
      (message.image === null || isForegroundImage(message.image));
  }
  return !Object.keys(message).some(key => !["type", "requestId", "action", "directory", "path"].includes(key)) &&
    (message.action === "readCustomImage" ? message.directory === undefined && isCustomImagePath(message.path) : message.path === undefined &&
    (["clearPreviews", "read", "createProject", "openProject", "listCustomImages", "chooseForegroundImage"].includes(message.action as string) ? message.directory === undefined : (message.action === "choose" || message.action === "clear" || message.action === "reveal") && ["resources", "prefabs", "customImages"].includes(message.directory as string)));
}

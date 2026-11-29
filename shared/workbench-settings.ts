import type { PanelMode, PanelWidths } from "./panel-width";

export type ExportDirectoryKind = "resources" | "prefabs";
export interface WorkbenchSettings { projectFile?: string; resourceDirectory?: string; prefabDirectory?: string; panelWidths?: Record<PanelMode, PanelWidths> }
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
  | { action: "read" | "createProject" | "openProject" }
  | { action: "choose" | "clear" | "reveal"; directory: ExportDirectoryKind };
export type WorkbenchSettingsRequest = { type: "workbenchSettings"; requestId: string } & WorkbenchSettingsAction;
export interface WorkbenchSettingsResult {
  type: "workbenchSettingsResult"; requestId?: string; settings: WorkbenchSettings; cancelled?: boolean; error?: string;
}
export function isWorkbenchSettingsRequest(raw: unknown): raw is WorkbenchSettingsRequest {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return false;
  const message = raw as Record<string, unknown>;
  return message.type === "workbenchSettings" && typeof message.requestId === "string" && message.requestId.length > 0 && message.requestId.length <= 80 && !Object.keys(message).some(key => !["type", "requestId", "action", "directory"].includes(key)) &&
    (["read", "createProject", "openProject"].includes(message.action as string) ? message.directory === undefined : (message.action === "choose" || message.action === "clear" || message.action === "reveal") && (message.directory === "resources" || message.directory === "prefabs"));
}

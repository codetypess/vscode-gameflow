import assert from "node:assert/strict";
import type * as vscode from "vscode";
import { readProject, relativeRoot, resolveRoot, writeProject } from "../src/gameflow-workspace";
import { WorkbenchSettingsController } from "../src/workbench-settings-controller";
import { referenceHost, Uri, TestTextDocument, workspace } from "./vscode-reference-host";
import { EXPORT_SETTINGS_KEY, isWorkbenchSettingsRequest, readExportSettings } from "../shared/workbench-settings";
import { isWebviewToHostMessage } from "../shared/protocol";

const uri = (path: string) => new Uri(path) as unknown as vscode.Uri;
function contextWith(values: Map<string, unknown>) {
  const state = {
    keys: () => [...values.keys()],
    get: (key: string) => values.get(key),
    update: async (key: string, value: unknown) => { values.set(key, value); }
  };
  return { workspaceState: state, globalState: { ...state, setKeysForSync: () => {} } } as Pick<vscode.ExtensionContext, "workspaceState" | "globalState">;
}

export const workbenchSettingsTests = [
  { name: "workbench settings adopt legacy resources only before new settings exist", run() {
    assert.deepEqual(readExportSettings(undefined, "file:///legacy"), { version: 1, resources: "file:///legacy" });
    const stored = { version: 1, resources: "file:///new", prefabs: "file:///prefabs" };
    const read = readExportSettings(stored, "file:///legacy");
    assert.deepEqual(read, stored); read.resources = "file:///mutated";
    assert.equal(stored.resources, "file:///new");
    assert.deepEqual(readExportSettings({ version: 1 }, "file:///legacy"), { version: 1 });
  } },
  { name: "workbench settings reject corrupt or unknown stored fields", run() {
    for (const invalid of [null, [], "path", {}, { version: 2 }, { version: 1, resources: 5 }, { version: 1, prefabs: "" }, { version: 1, path: "arbitrary" }]) assert.throws(() => readExportSettings(invalid), /设置无效/);
  } },
  { name: "workbench settings protocol accepts fixed actions and refuses arbitrary paths", run() {
    const base = { type: "workbenchSettings", requestId: "settings-test" };
    for (const action of [{ action: "read" }, { action: "openProject" }, { action: "createProject" }, { action: "choose", directory: "resources" }, { action: "clear", directory: "prefabs" }, { action: "reveal", directory: "resources" }]) {
      assert.equal(isWorkbenchSettingsRequest({ ...base, ...action }), true);
      assert.equal(isWebviewToHostMessage({ ...base, ...action }), true);
    }
    for (const action of [{ action: "openProject", directory: "resources" }, { action: "createProject", path: "/other" }, { action: "read", directory: "resources" }, { action: "choose", directory: "other" }, { action: "write", directory: "resources" }, { action: "choose", directory: "resources", path: "C:/arbitrary" }, { action: "reveal", directory: "resources", path: "C:/arbitrary" }, { action: "read", command: "run" }]) {
      assert.equal(isWorkbenchSettingsRequest({ ...base, ...action }), false);
      assert.equal(isWebviewToHostMessage({ ...base, ...action }), false);
    }
  } }
,
  { name: "GameFlow project creation migrates both roots and resolves them at the relocated file", async run() {
    referenceHost.reset();
    const old = { version: 1, resources: "file:///checkout/assets", prefabs: "file:///checkout/ui/prefabs" };
    const state = new Map<string, unknown>([[EXPORT_SETTINGS_KEY, old]]);
    const context = contextWith(state);
    const controller = new WorkbenchSettingsController(context);
    assert.equal(await controller.createProject(), false);
    referenceHost.picked = new Uri("/checkout/ui/game");
    await controller.createProject(uri("/checkout/ui/document.gameflow.json"));
    assert.equal(referenceHost.saveDefaultUri?.path, "/checkout/ui/新建项目.gameflow-workspace");
    const project = "/checkout/ui/game.gameflow-workspace";
    const contents = () => JSON.parse(referenceHost.files.get(project)!.toString());
    assert.deepEqual(contents(), { version: 1, resources: "../assets", prefabs: "prefabs" });
    const second = new WorkbenchSettingsController(context);
    assert.equal((await second.snapshot()).projectFile, project);
    for (const path of ["/checkout/ui", "/checkout/ui/导出 图片"]) referenceHost.directories.add(path);
    await Promise.all([second.set("resources", uri("/checkout/ui/导出 图片")), second.set("prefabs", uri("/checkout/ui"))]);
    assert.deepEqual(contents(), { version: 1, resources: "导出 图片", prefabs: "." });
    assert.deepEqual(state.get(EXPORT_SETTINGS_KEY), old);
    const moved = "/new/ui/game.gameflow-workspace";
    referenceHost.files.set(moved, referenceHost.files.get(project)!);
    referenceHost.picked = new Uri(moved);
    assert.equal(await controller.openProject(), true);
    assert.equal((await controller.snapshot()).resourceDirectory, "/new/ui/导出 图片");
    assert.equal((await controller.snapshot()).prefabDirectory, "/new/ui");
    await controller.set("resources");
    assert.equal((await controller.snapshot()).resourceDirectory, undefined);
    assert.equal(contents().resources, "导出 图片");
    controller.dispose(); second.dispose();
  } },
  { name: "invalid, cancelled and colliding project selections preserve the active project and dirty edits", async run() {
    referenceHost.reset();
    const controller = new WorkbenchSettingsController(contextWith(new Map()));
    const path = "/team/game.gameflow-workspace", valid = '{"version":1,"resources":"../images"}';
    referenceHost.files.set(path, valid);
    await controller.openProject(uri(path));
    assert.equal(await controller.openProject(), false);
    assert.equal(await controller.choose("resources"), false);
    referenceHost.picked = new Uri("/team/game");
    await assert.rejects(controller.createProject(), { code: "FileExists" });
    for (const invalid of ["/images", "D:/images", "D:images", "file:///images", "//server/share", "a\\b"]) {
      referenceHost.files.set("/bad.gameflow-workspace", JSON.stringify({ version: 1, prefabs: invalid }));
      await assert.rejects(controller.openProject(uri("/bad.gameflow-workspace")), /相对/);
    }
    assert.equal((await controller.snapshot()).resourceDirectory, "/images");
    const dirty = new TestTextDocument(new Uri(path), valid);
    dirty.isDirty = true; workspace.textDocuments.push(dirty);
    await assert.rejects(controller.set("resources"), /未保存/);
    assert.equal(referenceHost.files.get(path), valid);
    referenceHost.files.delete(path);
    await assert.rejects(controller.directories(), /无法读取 GameFlow 项目/);
    controller.dispose();
  } },
  { name: "both Windows export roots are serialized as Unix relative paths in the project file", async run() {
    referenceHost.reset();
    for (const [path, prefabs, resources, authority] of [
      ["/C:/Game/ui/demo.gameflow-workspace", "/c:/GAME/UI/export/prefabs", "/C:/Game/art/images", ""],
      ["/share/Game/ui/demo.gameflow-workspace", "/share/Game/ui/export/prefabs", "/share/Game/art/images", "studio"]
    ]) {
      const file = (path: string) => Object.assign(new Uri(path), { authority }) as unknown as vscode.Uri;
      const project = file(path);
      await writeProject(project, { version: 1, prefabs: relativeRoot(project, file(prefabs)), resources: relativeRoot(project, file(resources)) });
      const json = referenceHost.files.get(path)!.toString();
      assert.deepEqual(JSON.parse(json), { version: 1, resources: "../art/images", prefabs: "export/prefabs" });
      assert.equal(json.includes("\\"), false);
      assert.deepEqual((await readProject(project)).settings, JSON.parse(json));
    }
  } },
  { name: "portable project roots round trip on Windows drives and UNC shares", run() {
    const project = uri("/C:/Game/Config/game.gameflow-workspace");
    assert.equal(relativeRoot(project, uri("/c:/game/Art")), "../Art");
    assert.equal(resolveRoot(project, "../Art").path, "/C:/Game/Art");
    assert.equal(relativeRoot(project, uri("/C:/GAME/config")), ".");
    assert.throws(() => relativeRoot(project, uri("/D:/Game/Art")), /同一磁盘/);
    const share = (path: string) => Object.assign(new Uri(path), { authority: "server" }) as unknown as vscode.Uri;
    assert.equal(relativeRoot(share("/share/ui/game.gameflow-workspace"), share("/share/images")), "../images");
    assert.equal(resolveRoot(share("/share/ui/game.gameflow-workspace"), "../images").path, "/share/images");
    assert.equal(relativeRoot(share("/share/ui/game.gameflow-workspace"), share("/share")), "..");
    assert.throws(() => relativeRoot(share("/share/game.gameflow-workspace"), share("/other/images")), /共享目录/);
  } }
];

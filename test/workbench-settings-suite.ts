import assert from "node:assert/strict";
import { mock } from "node:test";
import type * as vscode from "vscode";
import { readProject, relativeRoot, resolveRoot, writeProject } from "../src/gameflow-workspace";
import { WorkbenchSettingsController } from "../src/workbench-settings-controller";
import { FileSystemError, referenceHost, Uri, TestTextDocument, workspace } from "./vscode-reference-host";
import { EXPORT_SETTINGS_KEY, MAX_FOREGROUND_IMAGE_BYTES, isWorkbenchSettingsRequest, readExportSettings, type WorkbenchSettingsResult } from "../shared/workbench-settings";
import { isWebviewToHostMessage } from "../shared/protocol";
import type { GameFlowPage } from "../shared/model";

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
  { name: "binding buttons reveal each file against its own root and reject stale bindings", async run() {
    referenceHost.reset();
    const context = contextWith(new Map([[EXPORT_SETTINGS_KEY, { version: 1, prefabs: "file:///project/prefabs" }]]));
    const controller = new WorkbenchSettingsController(context);
    const canvas = uri("/project/design/pages/login.gameflow.json");
    const page: GameFlowPage = {
      id: "page0001", name: "Login", kind: "screen", frame: { x: 0, y: 0, width: 100, height: 100 }, nodes: [],
      artPsd: { source: "../art/Login.psd", documentId: "art" },
      prefabSync: { version: 1, documentId: "design", pageId: "page0001", target: "ui/Login.lh", nodes: [] }
    };
    const psd = { type: "revealPageBinding", pageId: page.id, kind: "psd", expectedPath: "../art/Login.psd" } as const;
    const prefab = { ...psd, kind: "prefab", expectedPath: "ui/Login.lh" } as const;
    for (const request of [psd, prefab]) {
      assert.ok(isWebviewToHostMessage(request));
      await controller.revealPageBinding(canvas, page, request);
    }
    assert.equal(isWebviewToHostMessage({ ...psd, kind: "other" }), false);
    await assert.rejects(controller.revealPageBinding(canvas, page, { ...psd, expectedPath: "other.psd" }), /绑定已变化/);
    await assert.rejects(controller.revealPageBinding(canvas, { ...page, prefabSync: undefined }, prefab), /绑定已变化/);
    await context.workspaceState.update(EXPORT_SETTINGS_KEY, { version: 1 });
    await assert.rejects(controller.revealPageBinding(canvas, page, prefab), /预制体导出根目录/);
    referenceHost.directories.add("/project/design/art/Login.psd");
    await assert.rejects(controller.revealPageBinding(canvas, page, psd), /未指向文件/);
    const missing = mock.method(workspace.fs, "stat", async () => { throw new FileSystemError("FileNotFound", "missing"); });
    try { await assert.rejects(controller.revealPageBinding(canvas, page, psd), /找不到绑定文件.*Login\.psd/); }
    finally { missing.mock.restore(); }
    assert.deepEqual(referenceHost.commands.map(({ command, uri }) => [command, uri.path]), [
      ["revealFileInOS", "/project/design/art/Login.psd"], ["revealFileInOS", "/project/prefabs/ui/Login.lh"]
    ]);
    controller.dispose();
  } },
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
  { name: "design size requests accept only complete positive integer dimensions", run() {
    const request = { type: "workbenchSettings", requestId: "design-size", action: "setDesignSize" };
    const designSize = { width: 1080, height: 1920 };
    assert.ok(isWebviewToHostMessage({ ...request, designSize }));
    assert.ok(isWebviewToHostMessage({ ...request, designSize, projectFile: "/team/game.gameflow-workspace" }));
    for (const invalid of [undefined, { width: 1080 }, { width: 0, height: 10 }, { width: 1.5, height: 10 }, { width: 10, height: -1 }, { width: "10", height: 10 }, { width: 1, height: Infinity }, { width: 1, height: Number.MAX_SAFE_INTEGER + 1 }, { ...designSize, unit: "px" }]) {
      assert.equal(isWebviewToHostMessage({ ...request, designSize: invalid }), false);
    }
    assert.equal(isWebviewToHostMessage({ ...request, designSize, projectFile: 3 }), false);
    assert.equal(isWebviewToHostMessage({ ...request, designSize, path: "/other" }), false);
    assert.equal(isWebviewToHostMessage({ ...request, action: "read", designSize }), false);
  } },
  { name: "design sizes persist locally and in projects, broadcast, and stay with the selected project", async run() {
    referenceHost.reset();
    const context = contextWith(new Map());
    const controller = new WorkbenchSettingsController(context);
    const messages: WorkbenchSettingsResult[] = [];
    let send!: (message: unknown) => Promise<void>;
    const panel = { webview: {
      postMessage: async (message: WorkbenchSettingsResult) => { messages.push(message); },
      onDidReceiveMessage: (receive: typeof send) => { send = receive; return { dispose() {} }; }
    } } as unknown as vscode.WebviewPanel;
    const registration = controller.attach(panel, uri("/team/canvas.gameflow.json"));
    const localSize = { width: 1080, height: 1920 }, projectSize = { width: 1280, height: 720 };
    const request = { type: "workbenchSettings", requestId: "design-size", action: "setDesignSize" };
    await send({ ...request, designSize: localSize });
    assert.deepEqual(messages.at(-1)?.settings.designSize, localSize);
    assert.ok(messages.some(message => !message.requestId && message.settings.designSize?.width === localSize.width));
    const reopened = new WorkbenchSettingsController(context);
    try {
      assert.deepEqual((await reopened.snapshot()).designSize, localSize);
      const project = "/team/game.gameflow-workspace", other = "/team/other.gameflow-workspace";
      referenceHost.picked = new Uri(project);
      assert.ok(await controller.createProject());
      assert.deepEqual((await readProject(uri(project))).settings, { version: 1, designSize: localSize });
      referenceHost.directories.add("/team/images");
      await Promise.all([
        controller.set("resources", uri("/team/images")),
        send({ ...request, designSize: projectSize, projectFile: project })
      ]);
      assert.equal(messages.at(-1)?.error, undefined);
      assert.deepEqual((await readProject(uri(project))).settings, { version: 1, resources: "images", designSize: projectSize });
      assert.deepEqual((await reopened.snapshot()).designSize, projectSize);

      referenceHost.files.set(other, '{"version":1}');
      await controller.openProject(uri(other));
      assert.equal((await controller.snapshot()).designSize, undefined);
      await send({ ...request, designSize: localSize, projectFile: project });
      assert.match(messages.at(-1)?.error ?? "", /项目已切换/);
      assert.deepEqual((await readProject(uri(other))).settings, { version: 1 });
      assert.deepEqual((await readProject(uri(project))).settings.designSize, projectSize);

      referenceHost.files.set(other, '{"version":1,"designSize":{"width":0,"height":720}}');
      await assert.rejects(readProject(uri(other)), /设计尺寸/);
    } finally {
      reopened.dispose();
      registration.dispose();
      controller.dispose();
    }
  } },
  { name: "default foreground settings persist and broadcast selection, independent file stamp changes and clearing", async run() {
    referenceHost.reset();
    const context = contextWith(new Map());
    const controller = new WorkbenchSettingsController(context);
    const reopened = new WorkbenchSettingsController(context);
    function attach(path: string) {
      const messages: WorkbenchSettingsResult[] = [];
      let receive!: (message: unknown) => Promise<void>;
      const panel = { webview: {
        postMessage: async (message: WorkbenchSettingsResult) => { messages.push(message); },
        onDidReceiveMessage: (listener: typeof receive) => { receive = listener; return { dispose() {} }; }
      } } as unknown as vscode.WebviewPanel;
      const registration = controller.attach(panel, uri(path));
      return { messages, receive, registration };
    }
    const first = attach("/team/first.gameflow.json"), second = attach("/team/second.gameflow.json");
    const request = { type: "workbenchSettings", requestId: "foreground", action: "setForegroundImage" };
    const image = { name: "前景.png", dataUri: "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=" };
    const file = new Uri("/team/前景.png");
    const originalBytes = Buffer.from(image.dataUri.split(",")[1], "base64");
    let mtime = 1000;
    const originalStat = workspace.fs.stat;
    const stamps = mock.method(workspace.fs, "stat", async (source: Uri) => ({ ...await originalStat(source), mtime }));
    try {
      assert.equal((await controller.snapshot()).foregroundImage, undefined);
      for (const invalid of [
        undefined, { ...image, name: "../screen.png" }, { ...image, name: "screen.svg" },
        { ...image, dataUri: "file:///screen.png" }, { ...image, dataUri: "data:image/png;base64,abc" },
        { ...image, dataUri: "data:image/png;base64," + "a".repeat(MAX_FOREGROUND_IMAGE_BYTES / 3 * 4 + 4) }
      ]) assert.equal(isWebviewToHostMessage({ ...request, image: invalid }), false);
      assert.equal(isWebviewToHostMessage({ ...request, image, path: "file:///screen.png" }), false);
      const choose = { ...request, action: "chooseForegroundImage" };
      assert.equal(isWebviewToHostMessage({ ...choose, path: file.path }), false);

      assert.ok(isWebviewToHostMessage({ ...request, image }));
      await first.receive({ ...request, image });
      assert.deepEqual(first.messages.at(-1)?.settings.foregroundImage, image);
      assert.deepEqual(second.messages.at(-1)?.settings.foregroundImage, image);
      assert.deepEqual((await reopened.snapshot()).foregroundImage, image);

      await first.receive(choose);
      assert.equal(first.messages.at(-1)?.cancelled, true);
      assert.deepEqual(first.messages.at(-1)?.settings.foregroundImage, image);

      referenceHost.files.set(file.path, originalBytes);
      referenceHost.picked = file;
      await first.receive(choose);
      const expectImage = (bytes: Buffer) => {
        const expected = { ...image, dataUri: `data:image/png;base64,${bytes.toString("base64")}`, source: file.toString(), size: bytes.length, mtime };
        assert.deepEqual(first.messages.at(-1)?.settings.foregroundImage, expected);
        assert.deepEqual(second.messages.at(-1)?.settings.foregroundImage, expected);
      };
      expectImage(originalBytes);
      const watcher = referenceHost.watchers.at(-1)!;
      const fireChange = async () => {
        watcher.change.fire(file);
        await new Promise<void>(resolve => setImmediate(resolve));
      };
      const reads = referenceHost.reads.length;
      await fireChange();
      assert.equal(referenceHost.reads.length, reads);
      expectImage(originalBytes);
      const messages = second.messages.length;

      mtime++;
      await fireChange();
      expectImage(originalBytes);
      assert.equal(second.messages.length, messages + 1);

      const larger = Buffer.concat([originalBytes, Buffer.from([0])]);
      referenceHost.files.set(file.path, larger);
      await fireChange();
      expectImage(larger);
      assert.equal(second.messages.length, messages + 2);
      assert.deepEqual((await reopened.snapshot()).foregroundImage, second.messages.at(-1)?.settings.foregroundImage);

      referenceHost.files.delete(file.path);
      watcher.delete.fire(file);
      await new Promise<void>(resolve => setImmediate(resolve));
      assert.match(second.messages.at(-1)?.settings.foregroundImageError ?? "", /无法读取默认前景图/);
      referenceHost.files.set(file.path, larger);
      watcher.create.fire(file);
      await new Promise<void>(resolve => setImmediate(resolve));
      expectImage(larger);

      await second.receive({ ...request, image: null });
      assert.equal(first.messages.at(-1)?.settings.foregroundImage, undefined);
      assert.equal((await reopened.snapshot()).foregroundImage, undefined);
      assert.equal(watcher.disposed, true);
    } finally {
      stamps.mock.restore();
      first.registration.dispose(); second.registration.dispose();
      controller.dispose(); reopened.dispose();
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

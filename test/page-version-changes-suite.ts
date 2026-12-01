import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { migrateDocumentElementIds } from "../shared/document-id-migration";
import { createEmptyGameFlowDocument, type GameFlowNode, type GameFlowPage } from "../shared/model";
import { canvasVersionPages, compareCanvasVersions } from "../shared/page-version-changes";
import { isWebviewToHostMessage } from "../shared/protocol";
import { readCanvasVersion } from "../src/canvas-version-control";

const frame = { x: 0, y: 0, width: 100, height: 100 };
const control = (id: string, fields: Partial<GameFlowNode> = {}): GameFlowNode => ({ id, name: id, type: "text", frame, ...fields });
const board = (nodes: GameFlowNode[]): GameFlowPage => ({ id: "board001", name: "结算", kind: "screen", frame, nodes });

export const pageVersionChangesTests = [
  { name: "version review tracks exact page and node edits, including structure and local geometry", run() {
    const first = control("caption1", { text: "原文", style: { fontSize: 16 } });
    const second = control("caption2");
    const group = control("group001", { type: "container" });
    const before = board([first, second, group, control("removed1", { parentId: group.id }), control("moved001")]);
    const after = { ...board([
      control("insert01"), second, { ...first, text: "新文", style: { fontSize: 20 }, type: "button" },
      { ...before.nodes[4], parentId: group.id, frame: { ...frame, x: 10 } },
    ]), frame: { ...frame, width: 160 } };
    after.nodes.splice(3, 0, group);
    const review = compareCanvasVersions({ before, after });
    const changes = (id: string) => review.changes.filter(change => change.id === id).map(change => change.property ?? change.field).sort();
    assert.deepEqual(changes(first.id), ["order", "style.fontSize", "text", "type"]);
    assert.deepEqual(changes(second.id), ["order"]);
    assert.deepEqual(changes("moved001"), ["parent", "x"]);
    assert.deepEqual(changes(before.id), ["width"]);
    assert.equal(review.changes.find(change => change.id === "removed1")?.kind, "delete");
    assert.equal(review.nodes.get("removed1")?.parent, group.id);
    assert.equal(review.changes.find(change => change.id === "insert01")?.kind, "add");
    assert.equal(compareCanvasVersions({ before, after: before }).changes.length, 0);
    assert.ok(compareCanvasVersions({ after }).changes.every(change => change.kind === "add"));
  } },
  { name: "legacy ID migration pairs uniquely named pages and nested nodes through other edits", run() {
    const panel = control("old-panel", { name: "左列", type: "container" });
    const right = control("right-panel", { name: "右列", type: "container" });
    const legacy = { ...createEmptyGameFlowDocument("legacy-doc", "原型"), elementIdScheme: undefined, pages: [
      board([panel, right, control("old-label", { name: "文案", parentId: panel.id, text: "前" }),
        control("right-label", { name: "文案", parentId: right.id, text: "右" })]),
    ] };
    const current = migrateDocumentElementIds(legacy);
    const [page] = current.pages;
    page.nodes[2].text = "后";
    const review = compareCanvasVersions(canvasVersionPages(current, page.id, legacy));
    assert.deepEqual(review.changes.map(change => [change.kind, change.id, change.field]), [["edit", page.nodes[2].id, "text"]]);
    assert.equal(canvasVersionPages(current, page.id, { ...legacy, documentId: "other" }).before, undefined);
  } },
  { name: "version review requests accept only a supported local repository kind", run() {
    const request = { type: "pageVersionChanges", pageId: "board001", requestId: "a" };
    assert.ok(isWebviewToHostMessage({ ...request, repository: "git" }));
    assert.ok(isWebviewToHostMessage({ ...request, repository: "svn" }));
    assert.equal(isWebviewToHostMessage({ ...request, repository: "https://example.com/" }), false);
    assert.equal(isWebviewToHostMessage({ ...request, repository: "git", pageId: "" }), false);
  } },
  { name: "view changes reads Git HEAD when the extension host drops an empty Git config value", async run() {
    const directory = mkdtempSync(join(tmpdir(), "gameflow-version-"));
    const file = join(directory, "版本 [1]@1.gameflow.json");
    const git = (args: string[]) => execFileSync("git", args, { cwd: directory, windowsHide: true, stdio: "pipe" });
    const initialCount = process.env.GIT_CONFIG_COUNT;
    const index = Number(initialCount ?? 0);
    const key = "GIT_CONFIG_KEY_" + index;
    const value = "GIT_CONFIG_VALUE_" + index;
    const initialKey = process.env[key];
    const initialValue = process.env[value];
    const restore = (name: string, original: string | undefined) => {
      if (original === undefined) delete process.env[name];
      else process.env[name] = original;
    };
    try {
      git(["init", "--quiet"]);
      writeFileSync(file, "修改前\n");
      git(["add", "--", file]);
      git(["-c", "user.name=GameFlow Test", "-c", "user.email=gameflow@example.invalid",
        "-c", "commit.gpgSign=false", "commit", "--quiet", "-m", "baseline"]);
      writeFileSync(file, "修改后\n");
      process.env.GIT_CONFIG_COUNT = String(index + 1);
      process.env[key] = "gameflow.emptyValue";
      delete process.env[value];
      assert.equal(await readCanvasVersion(file, "git"), "修改前\n");
    } finally {
      restore("GIT_CONFIG_COUNT", initialCount);
      restore(key, initialKey);
      restore(value, initialValue);
      rmSync(directory, { recursive: true, force: true });
    }
  } },
];

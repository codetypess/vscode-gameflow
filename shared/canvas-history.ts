import { validateGameFlowDocument, type GameFlowDocument, type GameFlowPage } from "./model";

export type HistoryScope = string | null;
export type HistoryAction = "undo" | "redo";
export interface HistoryEntry<T> { scope: HistoryScope; change: T }
export type HistoryAvailability = Record<HistoryAction, HistoryScope[]>;
export const opposite = (action: HistoryAction): HistoryAction => action === "undo" ? "redo" : "undo";

/** null identifies the overview. Page IDs survive deletion and restoration. */
export class CanvasHistory<T> {
  private scopes = new Map<HistoryScope, Record<HistoryAction, HistoryEntry<T>[]>>();
  peek(scope: HistoryScope, action: HistoryAction) { return this.scopes.get(scope)?.[action].at(-1); }
  record(scope: HistoryScope, change: T) {
    const stacks = this.scopes.get(scope) ?? { undo: [], redo: [] };
    this.scopes.set(scope, stacks);
    const entry = { scope, change };
    stacks.undo.push(entry);
    if (stacks.undo.length > 80) stacks.undo.shift();
    stacks.redo.length = 0;
    return entry;
  }
  moved(entry: HistoryEntry<T>, action: HistoryAction) {
    const stacks = this.scopes.get(entry.scope);
    if (!stacks) return;
    // Native undo can revisit an entry after a scoped redo branch was discarded.
    for (const stack of [stacks.undo, stacks.redo]) {
      const index = stack.indexOf(entry);
      if (index >= 0) stack.splice(index, 1);
    }
    stacks[opposite(action)].push(entry);
  }
  availability(): HistoryAvailability {
    const result: HistoryAvailability = { undo: [], redo: [] };
    for (const [scope, stacks] of this.scopes) {
      if (stacks.undo.length) result.undo.push(scope);
      if (stacks.redo.length) result.redo.push(scope);
    }
    return result;
  }
}

const equal = (a: unknown, b: unknown) => a === b || JSON.stringify(a) === JSON.stringify(b);
const record = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
function conflict(): never { throw new Error("此操作涉及的内容已在其他编辑范围修改，请先撤销相应修改。"); }

// Merge only fields changed by this transaction (e.g. frame.x vs frame.width).
function replayFields(current: unknown, from: unknown, to: unknown): unknown {
  if (equal(from, to)) return current;
  if (equal(current, from)) return to;
  if (!record(current) || !record(from) || !record(to)) return conflict();
  const next = { ...current };
  for (const key of new Set([...Object.keys(from), ...Object.keys(to)])) {
    if (equal(from[key], to[key])) continue;
    const value = replayFields(current[key], from[key], to[key]);
    if (value === undefined) delete next[key]; else next[key] = value;
  }
  return next;
}

/** Replay an edit on today's pages, retaining later edits made in other scopes. */
export function replayCanvasChange(current: GameFlowDocument, from: GameFlowDocument, to: GameFlowDocument): GameFlowDocument {
  if (equal(current, from)) return to;
  if (current.documentId !== from.documentId || from.documentId !== to.documentId) return conflict();
  const { pages: original, ...before } = from, { pages: desired, ...after } = to;
  const { pages } = current;
  const oldPages = new Map(original.map(page => [page.id, page]));
  const newPages = new Map(desired.map(page => [page.id, page]));
  const existing = new Map(pages.map(page => [page.id, page]));
  const result: GameFlowPage[] = [];
  for (const page of pages) {
    const old = oldPages.get(page.id), next = newPages.get(page.id);
    if (!old) {
      if (next) return conflict();
      result.push(page);
    } else if (next) result.push(replayFields(page, old, next) as GameFlowPage);
  }
  for (const old of original) if (!existing.has(old.id) && !equal(old, newPages.get(old.id))) return conflict();
  // Preserve the transaction's page order and keep independently added boards in place.
  const target = desired.filter(page => existing.has(page.id) || !oldPages.has(page.id));
  const oldOrder = original.filter(page => newPages.has(page.id)).map(page => page.id);
  const reordered = !equal(oldOrder, desired.filter(page => oldPages.has(page.id)).map(page => page.id));
  if (reordered) {
    const values = new Map(result.map(page => [page.id, page]));
    const ordered = target.filter(page => values.has(page.id)).map(page => values.get(page.id)!);
    let index = 0;
    for (let i = 0; i < result.length; i++) if (newPages.has(result[i].id)) result[i] = ordered[index++];
  }
  const insertBefore = new Map<string, GameFlowPage[]>();
  let additions: GameFlowPage[] = [];
  for (const page of target) {
    if (!oldPages.has(page.id)) additions.push(page);
    else if (additions.length) { insertBefore.set(page.id, additions); additions = []; }
  }
  const restored = result.flatMap(page => [...insertBefore.get(page.id) ?? [], page]).concat(additions);
  const candidate = { ...replayFields(current, before, after) as GameFlowDocument, pages: restored };
  if (!validateGameFlowDocument(candidate).ok) return conflict();
  return candidate;
}

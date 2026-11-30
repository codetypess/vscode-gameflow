import type { CanvasSources } from "../../shared/canvas-references";
import type { GameFlowDocument, GameFlowPage } from "../../shared/model";
import type { PsdAsset } from "../../shared/psd-meta";

type Job = { board: HTMLElement; run: (signal: AbortSignal) => Promise<void>; controller: AbortController };

/** One whole board at a time. Read geometry at dispatch, after any pan or zoom. */
export class PagePreviewQueue {
  private pending = new Set<Job>();
  private active?: Job;
  private frame = 0;
  private zoomUntil = 0;
  preferred: string | null = null;

  constructor(private viewport: () => HTMLElement | null) {}

  zooming() { this.zoomUntil = performance.now() + 120; }

  enqueue(board: HTMLElement, run: Job["run"]) {
    const job = { board, run, controller: new AbortController() };
    this.pending.add(job);
    this.schedule();
    return () => {
      job.controller.abort();
      if (this.active === job) board.removeAttribute("data-preview-active");
      this.pending.delete(job);
      if (!this.pending.size) { cancelAnimationFrame(this.frame); this.frame = 0; }
    };
  }

  private schedule() {
    if (!this.frame && !this.active && this.pending.size) this.frame = requestAnimationFrame(() => {
      this.frame = 0;
      const view = this.viewport()?.getBoundingClientRect();
      if (!view?.width || performance.now() < this.zoomUntil) { this.schedule(); return; }
      const x = view.left + view.width / 2, y = view.top + view.height / 2;
      let first: Job | undefined, bestRank = Infinity, bestDistance = Infinity;
      for (const job of this.pending) {
        const rect = job.board.getBoundingClientRect();
        const visible = rect.right > view.left && rect.left < view.right && rect.bottom > view.top && rect.top < view.bottom;
        const rank = job.board.dataset.pageId === this.preferred ? 0 : visible ? 1 : 2;
        const distance = Math.hypot(rect.left + rect.width / 2 - x, rect.top + rect.height / 2 - y);
        if (rank < bestRank || rank === bestRank && distance < bestDistance) {
          first = job; bestRank = rank; bestDistance = distance;
        }
      }
      if (!first) return;
      this.preferred = null;
      this.pending.delete(first);
      const job = first;
      this.active = job;
      job.board.setAttribute("data-preview-active", "");
      void job.run(job.controller.signal).finally(() => {
        job.board.removeAttribute("data-preview-active");
        this.active = undefined;
        this.schedule();
      });
    });
  }
}

const identities = new WeakMap<object, number>();
let serial = 0;
export function previewIdentity(value?: object | null) {
  if (!value) return 0;
  if (!identities.has(value)) identities.set(value, ++serial);
  return identities.get(value)!;
}

// Use immutable source pages, including local templates, rather than the freshly composed page objects.
export function pagePreviewVersions(doc: GameFlowDocument | null, sources: CanvasSources, assets: Record<string, PsdAsset>) {
  const versions = new Map<string, string>();
  if (!doc) return versions;
  const byId = new Map(doc.pages.map(page => [page.id, page]));
  for (const page of doc.pages) {
    const seen = new Set<GameFlowPage>(), parts: unknown[] = [doc.documentId];
    const visit = (item: GameFlowPage) => {
      if (seen.has(item)) return;
      seen.add(item);
      parts.push(item.id, item.name, item.componentRootId, previewIdentity(item.nodes), item.frame.width, item.frame.height, item.background,
        previewIdentity(item.psdImportPreview), previewIdentity(assets[item.id]));
      for (const node of item.nodes) for (const ref of [node.prefab, node.cellPrefab]) {
        if (!ref || !("source" in ref)) continue;
        if (ref.source) parts.push(previewIdentity(sources));
        else { const child = byId.get(ref.pageId); if (child) visit(child); }
      }
    };
    visit(page);
    versions.set(page.id, JSON.stringify(parts));
  }
  return versions;
}

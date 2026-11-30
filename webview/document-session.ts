import type { GameFlowDocument } from "../shared/model";
import { GAMEFLOW_SCHEMA_VERSION } from "../shared/model";
import { migrateDocumentElementIds } from "../shared/document-id-migration";
import type { HostToWebviewMessage, WebviewToHostMessage } from "../shared/protocol";
import type { CanvasApplyRequest } from "../shared/canvas-instances";
import type { PrototypeCamera } from "../shared/prototype-navigation";

import { reconcileListCellInstances } from "../shared/list-cell-instances";
import type { CanvasSources } from "../shared/canvas-references";
import type { HistoryAction, HistoryAvailability, HistoryScope } from "../shared/canvas-history";

type Transform = (document: GameFlowDocument) => GameFlowDocument;
type Action = "save" | HistoryAction | { type: "history"; action: HistoryAction; scope: HistoryScope } | { type: "applyCanvas"; requestId: string; request: CanvasApplyRequest; expectedSources: Record<string,string> };
interface Candidate { document: GameFlowDocument; scope?: HistoryScope }
export interface DocumentState {
  initialOverviewCamera?: PrototypeCamera | null;
  document: GameFlowDocument | null;
  resourceName: string;
  dirty: boolean;
  pending: boolean;
  error: string | null;
  availableHistory?: HistoryAvailability;
}
const same = (a: GameFlowDocument | null, b: GameFlowDocument | null) => JSON.stringify(a) === JSON.stringify(b);

/** Serializes UI transactions against the host's document version. */
export class DocumentSession {
  state: DocumentState = { document: null, resourceName: "", dirty: false, pending: false, error: null };
  private sources: CanvasSources = {};
  private version = 0;
  private inFlight: GameFlowDocument | null = null;
  private queued: Candidate[] = [];
  private action: Action | null = null;
  private actions: (Action | { type: "edit"; transform: Transform; scope?: HistoryScope })[] = [];
  private refreshing = false;
  private initialized = false;
  private flushRequests: string[] = [];
  constructor(private post: (message: WebviewToHostMessage) => void, private changed: (state: DocumentState) => void) {}

  private publish(patch: Partial<DocumentState>) { this.state = { ...this.state, ...patch }; this.changed(this.state); }
  private send({ document, scope }: Candidate) {
    this.inFlight = document;
    this.publish({ pending: true });
    this.post({ type: "replaceDocument", baseVersion: this.version, document, ...(scope !== undefined && { scope }) });
  }
  private nextAction() {
    // A save can itself be waiting for the host's flush acknowledgement.
    if (this.action === "save") this.flush();
    if (this.inFlight || this.action || this.refreshing) return;
    let action = this.actions.shift();
    while (typeof action === "object" && action.type === "edit") {
      this.applyEdit(action.transform, action.scope);
      if (this.inFlight) return;
      action = this.actions.shift();
    }
    if (!action) { this.flush(); this.publish({ pending: false }); return; }
    this.action = action;
    this.publish({ pending: true });
    if (typeof action === "object") this.post(action.type === "history" ? action : { ...action, type: "applyCanvasOverrides", baseVersion: this.version });
    else this.post(action === "save" ? { type: "save" } : { type: "history", action });
  }
  private flush() {
    for (const requestId of this.flushRequests.splice(0)) this.post({ type: "workbenchFlushed", requestId });
  }
  private reset() { this.inFlight = null; this.queued = []; this.action = null; this.actions = []; }

  receive(message: HostToWebviewMessage) {
    if (message.type === "workbenchFlush") { this.flushRequests.push(message.requestId); this.nextAction(); return; }
    if (message.type === "psdOutputResult" || message.type === "psdResourceExportResult") return;
    if (message.type === "canvasSources") {
      if (JSON.stringify(this.sources) !== JSON.stringify(message.sources)) {
        this.sources = message.sources;
        this.edit(document => document);
      }
      return;
    }
    if (message.type === "documentError") {
      this.reset(); this.refreshing = true;
      this.publish({ document: null, pending: false, error: [message.message, ...message.details].join("\n") });
      return;
    }
    if (message.type === "updateRejected") {
      this.reset(); this.refreshing = true;
      this.publish({ pending: false, error: message.reason }); this.post({ type: "ready" }); return;
    }
    if (message.type === "commandCompleted") {
      const expected = this.action;
      if (!expected) return;
      if (typeof expected === "object" && expected.type === "applyCanvas") {
        if (message.action !== "applyCanvas" || message.requestId !== expected.requestId) return;
      } else if (message.action !== (typeof expected === "object" ? expected.action : expected)) return;
      this.action = null;
      this.nextAction(); return;
    }
    if (message.type !== "init" && message.type !== "documentChanged") return;
    if (message.type !== "init" && message.documentVersion < this.version) return;
    const ownAck = this.inFlight !== null && same(message.document, this.inFlight);
    if (message.type !== "init" && message.documentVersion === this.version && this.inFlight && !ownAck) return;
    this.version = message.documentVersion;
    this.refreshing = false;
    if (message.type === "init") this.publish({ resourceName: message.resourceName, initialOverviewCamera: message.overviewCamera ?? null });
    if (message.history) this.state = { ...this.state, availableHistory: message.history };
    while (ownAck && this.queued.length) {
      const next = this.queued.shift()!;
      if (same(next.document, message.document)) continue;
      this.publish({ dirty: true, error: null }); this.send(next); return;
    }
    if (this.action) {
      this.publish({ document: message.document, dirty: message.dirty, error: null }); return;
    }
    // An exact host acknowledgement can retain the already-rendered immutable document.
    const confirmed = ownAck ? this.inFlight! : message.document;
    this.inFlight = null; this.queued = [];
    this.publish({ document: confirmed, dirty: message.dirty, error: null });
    if (message.type === "init" && !this.initialized) {
      this.initialized = true;
      try { this.edit(migrateDocumentElementIds); }
      catch (error) { this.publish({ error: error instanceof Error ? error.message : String(error) }); }
    }
    this.nextAction();
  }

  edit(transform: Transform, scope?: HistoryScope) {
    if (!this.state.document || this.refreshing) return;
    if (this.action || this.actions.length) { this.actions.push({ type: "edit", transform, scope }); return; }
    this.applyEdit(transform, scope);
  }
  private applyEdit(transform: Transform, scope?: HistoryScope) {
    if (!this.state.document) return;
    const candidate = reconcileListCellInstances(transform(this.state.document), this.sources, this.state.document);
    if (same(candidate, this.state.document)) return;
    const next = { ...candidate, schemaVersion: GAMEFLOW_SCHEMA_VERSION };
    this.publish({ document: next, dirty: true });
    const candidateWithScope = { document: next, scope };
    if (!this.inFlight) this.send(candidateWithScope);
    else if (scope === undefined && this.queued.length && this.queued.at(-1)!.scope === undefined) this.queued[this.queued.length - 1] = candidateWithScope;
    else this.queued.push(candidateWithScope);
  }
  command(action: Action) {
    if (!this.state.document || this.refreshing) return;
    this.actions.push(action); this.nextAction();
  }
  applyCanvas(request: CanvasApplyRequest, expectedSources: Record<string,string>) {
    this.command({ type: "applyCanvas", requestId: `canvas-${Date.now()}-${++applySerial}`, request, expectedSources });
  }
}
let applySerial = 0;

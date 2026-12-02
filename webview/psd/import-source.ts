import type { PsdAsset } from "../../shared/psd-meta";
import type { GameFlowPage } from "../../shared/model";
import type { HostToWebviewMessage, WebviewToHostMessage } from "../../shared/protocol";
import { postHostMessage } from "../vscode-api";
import { psdTask } from "./io";

type ImportResponse = Extract<HostToWebviewMessage, { type: "psdImportChoice" | "psdImportCommitted" }>;

function requestImport<T extends ImportResponse["type"]>(request: Extract<WebviewToHostMessage, { type: "choosePsdImport" | "commitPsdImport" }>,
  type: T, timeout: number): Promise<Extract<ImportResponse, { type: T }>> {
  return new Promise((resolve, reject) => {
    const done = () => { clearTimeout(timer); window.removeEventListener("message", receive); };
    const receive = ({ data }: MessageEvent<Extract<ImportResponse, { type: T }>>) => {
      if (data?.type !== type || data.requestId !== request.requestId) return;
      done();
      if (data.error) reject(new Error(data.error)); else resolve(data);
    };
    const timer = window.setTimeout(() => { done(); reject(new Error("PSD 导入请求超时，请重试。")); }, timeout);
    window.addEventListener("message", receive);
    postHostMessage(request);
  });
}

export async function choosePsdImport() {
  const selectionId = crypto.randomUUID();
  const { name, base64 } = await requestImport({ type: "choosePsdImport", requestId: selectionId }, "psdImportChoice", 300000);
  if (!name || !base64) return;
  const bytes = Uint8Array.from(atob(base64), c => c.charCodeAt(0));
  return { selectionId, file: new File([bytes], name) };
}

export async function commitPsdImport(selectionId: string, page: GameFlowPage) {
  const result = await requestImport({ type: "commitPsdImport", requestId: crypto.randomUUID(), selectionId, page }, "psdImportCommitted", 45000);
  if (!result.page) throw new Error("PSD 导入结果不完整。");
  return result.page;
}

export async function readImportSource(pageId: string) {
  const requestId = crypto.randomUUID();
  const reply = await new Promise<Extract<HostToWebviewMessage, { type: "psdImportSourceResult" }> | undefined>(resolve => {
    const finish = (data?: Extract<HostToWebviewMessage, { type: "psdImportSourceResult" }>) => {
      clearTimeout(timer); window.removeEventListener("message", receive); resolve(data);
    };
    const receive = ({ data }: MessageEvent<HostToWebviewMessage>) => {
      if (data?.type === "psdImportSourceResult" && data.requestId === requestId) finish(data);
    };
    const timer = setTimeout(finish, 15000);
    window.addEventListener("message", receive);
    postHostMessage({ type: "psdImportSource", requestId, pageId });
  });
  if (!reply?.base64 || !reply.name) return;
  const bytes = Uint8Array.from(atob(reply.base64), c => c.charCodeAt(0));
  return psdTask<PsdAsset>("readPage", bytes.buffer, reply.name);
}

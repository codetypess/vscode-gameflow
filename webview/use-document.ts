import { useEffect, useRef, useState } from "react";
import type { HostToWebviewMessage } from "../shared/protocol";
import { DocumentSession } from "./document-session";
import { postHostMessage } from "./vscode-api";

export function useDocument(scope: string | null) {
  const session = useRef<DocumentSession>();
  const [state, setState] = useState(() => ({ document: null, resourceName: "", dirty: false, pending: false, error: null }) as DocumentSession["state"]);
  if (!session.current) session.current = new DocumentSession(postHostMessage, setState);
  const controller = session.current;
  useEffect(() => {
    const listener = (event: MessageEvent<HostToWebviewMessage>) => {
      if (event.data && typeof event.data === "object") controller.receive(event.data);
    };
    window.addEventListener("message", listener); postHostMessage({ type: "ready" });
    return () => window.removeEventListener("message", listener);
  }, [controller]);
  return { ...state, edit: (transform: Parameters<DocumentSession["edit"]>[0], editScope = scope) => controller.edit(transform, editScope), read: () => controller.state.document,
    applyCanvas: controller.applyCanvas.bind(controller),
    history: (action: "undo" | "redo") => controller.command({ type: "history", action, scope }), save: () => controller.command("save") };
}

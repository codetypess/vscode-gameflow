import React, { useState } from "react";
import { createRoot } from "react-dom/client";
import { PsdWorkspace } from "../webview/psd/workspace";
import { connectPhotoCraft } from "../webview/psd/photocraft";
import { renderSliceExportBatch } from "../webview/psd/slice-render";
import "../webview/style.css";

connectPhotoCraft(async request => {
  try {
    const image = await window.renderFixture(request);
    window.postMessage({ type: request.type + "Result", requestId: request.requestId, image });
  } catch (error) {
    window.postMessage({ type: request.type + "Result", requestId: request.requestId, error: error.message });
  }
});

function Harness({ initial }) {
  const [asset, setAsset] = useState(initial), [changes, setChanges] = useState(0);
  window.galleryAsset = asset; window.galleryChanges = changes;
  window.updateGalleryAsset = next => setAsset(previous => typeof next === "function" ? next(previous) : next);
  window.exportGallery = () => renderSliceExportBatch(asset);
  const binding = { loaded: { asset, bytes: new ArrayBuffer(0) }, dirty: changes > 0, pending: false, busy: false,
    status: "", configPath: asset.name + ".meta.json", change: next => { setChanges(count => count + 1); setAsset(next); },
    save: async () => {}, history: async () => {}, retry() {} };
  const settings = { settings: {}, busy: false, open: false, ensureResources: () => false };
  return <PsdWorkspace mode="slice" active binding={binding} settings={settings} />;
}

const root = createRoot(document.querySelector("#root"));
window.mountGallery = asset => root.render(<Harness initial={asset} key={asset.documentId} />);
window.galleryReady = true;

const RESOURCES = "resourceurls";
const URI_LIST = "application/vnd.code.uri-list";

export function isExplorerFileDrag(transfer: Pick<DataTransfer, "types">): boolean {
  return transfer.types.includes(RESOURCES) || transfer.types.includes(URI_LIST);
}

export function explorerFileUri(transfer: Pick<DataTransfer, "getData">): string {
  const resources = transfer.getData(RESOURCES);
  const uris: unknown = resources ? JSON.parse(resources) :
    transfer.getData(URI_LIST).split(/\r?\n/).map(line => line.trim()).filter(line => line && !line.startsWith("#"));
  if (!Array.isArray(uris) || uris.length !== 1 || typeof uris[0] !== "string" ||
      !uris[0] || uris[0].length > 8192 || /[\x00-\x1f]/.test(uris[0])) {
    throw new Error("请一次拖入一个 .gameflow.json 文件。");
  }
  return uris[0];
}

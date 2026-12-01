import { writePsdUint8Array, type Psd } from "ag-psd";

export function writeLayeredPsd(psd: Psd): Uint8Array {
  const pending = [...psd.children ?? []];
  let records = 0;
  while (pending.length) {
    const layer = pending.pop()!;
    // The signed 16-bit count can use either sign. Each group also has a closing record.
    records += layer.children ? 2 : 1;
    if (records > 0x7fff) throw new Error("PSD 图层记录超出格式上限（32,767 条，含分组标记）。");
    if (layer.children) {
      for (const child of layer.children) pending.push(child);
    }
  }
  return writePsdUint8Array(psd, { generateThumbnail: false, invalidateTextLayers: false });
}

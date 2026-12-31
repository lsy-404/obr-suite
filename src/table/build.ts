import type { TableItem, Vec } from "./items";
import type { Store } from "./store";
import type { FileRow } from "./files";

export function base(store: Store, type: string, layer: string, name: string, position: Vec): TableItem {
  return {
    id: crypto.randomUUID(), type, name, layer, position, visible: true, locked: false, zIndex: Date.now(), rotation: 0, scale: { x: 1, y: 1 }, metadata: {},
    createdUserId: store.me.id, lastModified: new Date().toISOString(), lastModifiedUserId: store.me.id,
  };
}
const richText = (text: string) => text.split("\n").map(line => ({ type: "paragraph", children: [{ text: line }] }));
export const withText = (content: any, text: string) => ({ ...content, plainText: text, richText: richText(text) });
export const textContent = (text: string, style: object = {}) => ({
  type: "PLAIN", plainText: text, richText: richText(text), width: "AUTO", height: "AUTO",
  style: { padding: 8, fontFamily: "Roboto", fontSize: 24, fontWeight: 400, textAlign: "CENTER", textAlignVertical: "BOTTOM", fillColor: "#ffffff", fillOpacity: 1, strokeColor: "#000000", strokeOpacity: 1, strokeWidth: 0, lineHeight: 1.5, ...style },
});
/** Image fields shared by scene items and the SDK's asset downloads. */
export function imageFields(file: FileRow, dpi: number) {
  const map = file.type === "MAP", columns = map ? Number(/(\d{1,3})\s*[x×]\s*\d{1,3}(?!\d)/i.exec(file.name)?.[1]) : 0;
  return {
    image: { url: file.url, width: file.width, height: file.height, mime: file.mime }, text: textContent(""), textItemType: "LABEL",
    grid: { dpi: map ? columns ? file.width / columns : dpi : Math.max(file.width, file.height), offset: map ? { x: 0, y: 0 } : { x: file.width / 2, y: file.height / 2 } },
  };
}
export function imageItem(store: Store, file: FileRow, position: Vec): TableItem {
  return { ...base(store, "IMAGE", file.type, file.name, position), ...imageFields(file, store.grid.dpi), locked: file.type === "MAP" };
}

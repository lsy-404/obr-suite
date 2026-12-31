import { ROOM_KEY, request } from "../session";
import type { Store } from "./store";

export interface FileRow { id: string; name: string; type: string; mime: string; width: number; height: number; size: number; url: string }
const MAX = 20_000_000, LARGE = 3_000_000, SIDE = 8192;

export class Files {
  constructor(private store: Store) {}
  private call<T>(path = "", init?: RequestInit): Promise<T> { return request<T>(`/api/rooms/${this.store.room}/files${path}`, init, this.store.roomMeta[ROOM_KEY] as string); }
  private url = (file: Omit<FileRow, "url">): FileRow => ({ ...file, url: `${location.origin}/files/${this.store.room}/${file.id}` });
  async list(): Promise<FileRow[]> { return (await this.call<{ files: FileRow[] }>()).files.map(this.url); }
  async remove(id: string): Promise<void> { await this.call(`/${id}`, { method: "DELETE" }); }
  async upload(source: Blob, name: string, type?: string): Promise<FileRow> {
    let bitmap: ImageBitmap;
    try { bitmap = await createImageBitmap(source); } catch { throw new Error(`${name} 不是可用的图片`); }
    let { width, height } = bitmap, blob = source;
    if (source.type !== "image/gif" && (source.size > LARGE || Math.max(width, height) > SIDE || !/^image\/(png|jpeg|webp|avif)$/.test(source.type))) {
      const k = Math.min(1, SIDE / Math.max(width, height)), canvas = document.createElement("canvas");
      canvas.width = width = Math.max(1, Math.round(width * k)); canvas.height = height = Math.max(1, Math.round(height * k));
      canvas.getContext("2d")!.drawImage(bitmap, 0, 0, width, height);
      blob = await new Promise<Blob>((done, fail) => canvas.toBlob(b => b ? done(b) : fail(new Error(`${name} 无法转换`)), "image/webp", 0.88));
    }
    bitmap.close();
    if (blob.size > MAX) throw new Error(`${name} 超过 20 MB`);
    const query = new URLSearchParams({ name: name.replace(/\.\w{2,5}$/, "").slice(0, 100) || "图片", type: type ?? (Math.max(width, height) >= 1200 ? "MAP" : "CHARACTER"), width: String(width), height: String(height) });
    return this.url(await this.call(`?${query}`, { method: "POST", headers: { "Content-Type": blob.type }, body: blob }));
  }
}

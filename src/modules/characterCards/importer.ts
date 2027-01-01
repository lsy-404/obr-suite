import OBR from "@owlbear-rodeo/sdk";
import { parseXlsx } from "../../../worker/xlsx";
import { assetUrl } from "../../asset-base";
import { CLOUD_ORIGIN } from "../../cloud";
import { readJson } from "../../session";
import { readSheet } from "./builder";

export const IMPORT_MODAL = "com.obr-suite/cc-import";

/** Opens the import window for dropped files, one token, or a card to replace. */
export async function openImporter(to: { files?: File[]; itemId?: string; card?: string } = {}): Promise<void> {
  const params = new URLSearchParams();
  let taken: Promise<void> | undefined;
  if (to.itemId) params.set("itemId", to.itemId);
  if (to.card) params.set("card", to.card);
  if (to.files?.length) {
    const id = crypto.randomUUID(), channel = new BroadcastChannel(id);
    taken = new Promise(ok => { channel.onmessage = () => { channel.postMessage(to.files); channel.close(); ok(); }; });
    params.set("drop", id);
  }
  await OBR.modal.open({ id: IMPORT_MODAL, url: `${assetUrl("cc-import.html")}?${params}`, width: 860, height: 620, hidePaper: true });
  await taken;
}

export const droppedFiles = (id: string): Promise<File[]> => new Promise(ok => {
  const channel = new BroadcastChannel(id);
  channel.onmessage = e => { ok(e.data as File[]); channel.close(); };
  channel.postMessage("ready");
});

const isObject = (v: unknown): v is Record<string, any> => !!v && typeof v === "object" && !Array.isArray(v);

async function readSheetJson(text: string): Promise<any> {
  let value: unknown;
  try { value = JSON.parse(text); } catch { throw new Error("内容不是 JSON"); }
  if (!isObject(value) || !["abilities", "identity", "character", "schemaVersion", "dnd_card_web"].some(k => k in value)) throw new Error("这份 JSON 不是角色卡");
  return readSheet(value);
}

export async function readFile(file: File): Promise<any> {
  if (/\.xlsx$/i.test(file.name)) return parseXlsx(new Uint8Array(await file.arrayBuffer()));
  if (/\.json$/i.test(file.name)) return readSheetJson(await file.text());
  throw new Error("只支持 xlsx 和 json 文件");
}

/** Accepts sheet JSON, or the address of a card on this site or the earlier one. */
export async function readText(text: string): Promise<any> {
  const link = /\/characters\/([\w-]+)\/([\w-]+)/.exec(/^https?:\/\/\S+$/.test(text) ? decodeURIComponent(text) : "");
  if (link) return readJson(await fetch(`${CLOUD_ORIGIN}/characters/${link[1]}/${link[2]}/data.json`, { cache: "no-store" }));
  if (/^https?:/.test(text)) throw new Error("这个链接不是角色卡");
  return readSheetJson(text);
}

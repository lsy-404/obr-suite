import OBR from "@owlbear-rodeo/sdk";
import { cloudJson, cloudSession, roomPath, ROOM_KEY } from "../../cloud";
import { BC_LOG_CHANGED, BATTLE, type LogEntry } from "./types";

const KEEP = 500;
const key = () => `${BATTLE}/log/${OBR.room.id}`;

export function readLocal(): LogEntry[] {
  try { const rows = JSON.parse(localStorage.getItem(key()) ?? "[]"); return Array.isArray(rows) ? rows : []; } catch { return []; }
}

export function saveLocal(entries: LogEntry[]): void {
  const rows = new Map(readLocal().map(e => [e.id, e]));
  for (const e of entries) rows.set(e.id, e);
  localStorage.setItem(key(), JSON.stringify([...rows.values()].sort((a, b) => a.ts - b.ts).slice(-KEEP)));
  void OBR.broadcast.sendMessage(BC_LOG_CHANGED, {}, { destination: "LOCAL" });
}

let pending: LogEntry[] = [], timer = 0;
async function flush() {
  timer = 0;
  const batch = pending;
  pending = [];
  if (!cloudSession() || typeof (await OBR.room.getMetadata())[ROOM_KEY] !== "string") return;
  try { await cloudJson(`${roomPath()}/log`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ entries: batch }) }); }
  catch (error) { console.warn("[battle] log upload failed", error); }
}
export function upload(entry: LogEntry): void {
  if (new TextEncoder().encode(JSON.stringify(entry)).length > 4096) return;
  pending.push(entry);
  if (!timer) timer = window.setTimeout(() => void flush(), 3000);
}

export async function readCloud(): Promise<LogEntry[]> {
  if (!cloudSession()) return [];
  const { entries } = await cloudJson<{ entries: LogEntry[] }>(`${roomPath()}/log?limit=200`);
  return entries;
}

/** Visible rows with reverted ones marked, plus the snapshot behind each row. */
export function compose(entries: LogEntry[]): { entry: LogEntry; undone: boolean; state?: LogEntry }[] {
  const unique = [...new Map(entries.map(e => [e.id, e])).values()].sort((a, b) => a.ts - b.ts);
  const undone = new Set(unique.filter(e => e.kind === "undo").map(e => e.of)), states = new Map(unique.filter(e => e.kind === "state").map(e => [e.of, e]));
  return unique.filter(e => e.kind !== "state" && e.kind !== "undo").map(entry => ({ entry, undone: undone.has(entry.id), state: states.get(entry.id) }));
}

import { useEffect, useState } from "preact/hooks";
import { CloudError, cloudSession, request, setCloudSession } from "../session";
import { Icon } from "./icons";

interface Row { room: string; name: string; owner: number }

export function Lobby({ onSignOut }: { onSignOut: () => void }) {
  const [rows, setRows] = useState<Row[] | null>(null), [name, setName] = useState(""), [busy, setBusy] = useState(false), [message, setMessage] = useState("");
  const run = async (job: () => Promise<void>) => {
    setBusy(true); setMessage("");
    try { await job(); } catch (error) { if (error instanceof CloudError && error.status === 401) return signOut(); setMessage((error as Error).message); }
    setBusy(false);
  };
  const signOut = () => { setCloudSession(null); onSignOut(); };
  const load = async () => setRows((await request<{ tables: Row[] }>("/api/tables")).tables);
  useEffect(() => void run(load), []);
  const create = () => run(async () => { location.hash = (await request<{ room: string }>("/api/tables", { method: "POST", body: JSON.stringify({ name }) })).room; });
  const rename = (row: Row) => { const next = prompt("房间名", row.name)?.trim(); if (next && next !== row.name) void run(async () => { await request(`/api/tables/${row.room}`, { method: "PATCH", body: JSON.stringify({ name: next }) }); await load(); }); };
  const remove = (row: Row) => { if (confirm(row.owner ? `删除“${row.name}”及其中的全部场景、图片和角色卡？` : `从列表移除“${row.name}”？`)) void run(async () => { await request(`/api/tables/${row.room}`, { method: "DELETE" }); await load(); }); };
  return <div class="lobby">
    <header><h1>命运狭间</h1><span>{cloudSession()?.user.name}</span><button class="icon" title="退出登录" aria-label="退出登录" onClick={signOut}><Icon name="exit" /></button></header>
    <form class="row" onSubmit={e => { e.preventDefault(); void create(); }}><input value={name} onInput={e => setName(e.currentTarget.value)} placeholder="新房间的名字" aria-label="新房间的名字" autoComplete="off" data-1p-ignore data-lpignore="true" maxLength={60} /><button class="primary" disabled={busy}>新建房间</button></form>
    <p class="message" role="alert">{message}</p>
    <ul>{rows?.map(row => <li key={row.room}><a href={`#${row.room}`}>{row.owner ? <Icon name="crown" /> : null}<b>{row.name}</b></a>
      {row.owner ? <button class="icon" title="改名" aria-label={`给${row.name}改名`} onClick={() => rename(row)}><Icon name="edit" /></button> : null}
      <button class="icon" title={row.owner ? "删除" : "移除"} aria-label={`${row.owner ? "删除" : "移除"}${row.name}`} onClick={() => remove(row)}><Icon name={row.owner ? "trash" : "close"} /></button></li>)}</ul>
    {rows && !rows.length && <p class="empty">还没有房间</p>}
  </div>;
}

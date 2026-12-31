import OBR from "@owlbear-rodeo/sdk";
import { render } from "preact";
import { useEffect, useState } from "preact/hooks";
import { Icon } from "./icons";
import { useReady } from "./page";
import { corePlugin, parsePlugin, readPlugins, samplePlugins, writePlugins, type InstalledPlugin, type RulePlugin } from "./rules";
import { BATTLE } from "./types";

function save(plugin: RulePlugin) {
  const link = document.createElement("a");
  link.href = URL.createObjectURL(new Blob([JSON.stringify(plugin, null, 2)], { type: "application/json" }));
  link.download = `${plugin.id}.json`;
  link.click();
  URL.revokeObjectURL(link.href);
}

function Rules() {
  const [list, setList] = useState<InstalledPlugin[]>([]), [gm, setGm] = useState(false), [draft, setDraft] = useState<string | null>(null), [error, setError] = useState("");
  useEffect(() => {
    void OBR.player.getRole().then(r => setGm(r === "GM"));
    void OBR.scene.getMetadata().then(m => setList(readPlugins(m)));
    return OBR.scene.onMetadataChange(m => setList(readPlugins(m)));
  }, []);
  const write = async (next: InstalledPlugin[]) => {
    try { await writePlugins(next); setList(next); setError(""); return true; }
    catch (e) { setError(`没有保存：${e instanceof Error ? e.message : (e as any)?.error?.message ?? "场景数据超出容量"}`); return false; }
  };
  const install = async (text: string) => {
    try {
      const plugin = parsePlugin(JSON.parse(text));
      if (await write([...list.filter(p => p.plugin.id !== plugin.id), { enabled: true, plugin }])) setDraft(null);
    } catch (e) { setError((e as Error).message); }
  };
  const edit = (plugin: RulePlugin) => { setError(""); setDraft(JSON.stringify(plugin, null, 2)); };
  const blank: RulePlugin = { id: "my-rule", name: "我的规则", version: "1.0.0", hooks: [{ on: "attack.before", when: "!ranged && attacker.bloodied", do: [{ op: "advantage", reason: "困兽之斗" }] }] };
  return <div class="panel col" style={{ borderRadius: 0 }}>
    <header class="head" style={{ cursor: "default" }}><h1 class="serif">规则插件</h1><button class="icon" title="关闭" aria-label="关闭" onClick={() => void OBR.modal.close(`${BATTLE}/rules`)}><Icon name="close" /></button></header>
    {error && <div class="error" role="alert">{error}</div>}
    {draft !== null ? <>
      <textarea class="editor scroll" spellcheck={false} aria-label="插件 JSON" value={draft} onInput={e => setDraft(e.currentTarget.value)} />
      <div class="foot"><button class="btn main" onClick={() => void install(draft)}>保存</button><button class="btn" onClick={() => { setDraft(null); setError(""); }}>取消</button></div>
    </> : <>
      <div class="plugins scroll">
        {[{ enabled: true, plugin: corePlugin }, ...list].map(({ enabled, plugin }) => {
          const core = plugin.id === corePlugin.id;
          return <div class="plugin" key={plugin.id}>
            <input type="checkbox" checked={enabled} disabled={core || !gm} aria-label={`启用${plugin.name}`} onChange={e => void write(list.map(p => p.plugin.id === plugin.id ? { ...p, enabled: e.currentTarget.checked } : p))} />
            <div><b>{plugin.name}</b>{plugin.desc && <p>{plugin.desc}</p>}</div>
            {gm && !core && <button class="btn" onClick={() => edit(plugin)}>编辑</button>}
            <button class="btn" onClick={() => save(plugin)}>导出</button>
            {gm && !core && <button class="btn" onClick={() => void write(list.filter(p => p.plugin.id !== plugin.id))}>移除</button>}
          </div>;
        })}
        {gm && samplePlugins.filter(s => !list.some(p => p.plugin.id === s.id)).map(s => <div class="plugin" key={s.id} style={{ borderStyle: "dashed" }}><div><b>{s.name}</b><p>{s.desc}</p></div><button class="btn" onClick={() => void write([...list, { enabled: true, plugin: s }])}>安装</button></div>)}
      </div>
      {gm && <div class="foot"><button class="btn main" onClick={() => edit(blank)}>新建</button>
        <label class="btn" style={{ display: "grid", placeItems: "center", cursor: "pointer" }}>导入 JSON<input type="file" accept=".json,application/json" hidden onChange={e => { const file = e.currentTarget.files?.[0]; e.currentTarget.value = ""; if (file) void file.text().then(install); }} /></label></div>}
    </>}
  </div>;
}
const App = () => useReady() ? <Rules /> : null;
render(<App />, document.getElementById("root")!);

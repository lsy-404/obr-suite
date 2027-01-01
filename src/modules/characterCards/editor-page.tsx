import OBR from "@owlbear-rodeo/sdk";
import { render } from "preact";
import { useEffect, useRef, useState } from "preact/hooks";
import { assetUrl } from "../../asset-base";
import { CLOUD_ORIGIN } from "../../cloud";
import { readJson } from "../../session";
import { Icon } from "../battle/icons";
import { useReady } from "../battle/page";
import "../battle/battle.css";
import { blankCard, BUILDER_LOCK, EDITOR_MODAL, fromBuilder, openDraft, readDraft, toBuilder } from "./builder";
import { downloadXlsx } from "./excel";
import { openImporter } from "./importer";
import { saveCard } from "./save";
import "./editor.css";

const params = new URLSearchParams(location.search), cardId = params.get("card") ?? "";
const close = () => OBR.modal.close(EDITOR_MODAL), why = (e: unknown) => e instanceof Error ? e.message : String(e);
const content = ({ updatedAt, revision, ...card }: any) => JSON.stringify(card);

function Editor() {
  const [src, setSrc] = useState(""), [error, setError] = useState(""), [busy, setBusy] = useState(false), [leaving, leave] = useState(false);
  const frame = useRef<HTMLIFrameElement>(null), before = useRef<any>(), saved = useRef(""), id = cardId ? `card:${cardId}` : `draft:${OBR.room.id}`;

  useEffect(() => void (async () => {
    if ((await navigator.locks.query()).held?.some(l => l.name === BUILDER_LOCK)) throw new Error("车卡窗口已在另一个标签页打开");
    if (cardId) {
      before.current = await readJson(await fetch(`${CLOUD_ORIGIN}/characters/${encodeURIComponent(OBR.room.id)}/${encodeURIComponent(cardId)}/data.json`, { cache: "no-store" }));
      const native = await toBuilder(before.current, id);
      saved.current = content(native);
      await openDraft(native, false);
    } else await openDraft(blankCard(id), true);
    setSrc(`${assetUrl("card-viewer/index.html")}?intro=0&lang=zh`);
  })().catch(e => setError(why(e))), []);

  /** The builder writes to storage shortly after each edit, so wait for two equal reads. */
  const current = async () => {
    (frame.current?.contentDocument?.activeElement as HTMLElement | null)?.blur();
    for (let last = ""; ;) {
      await new Promise(ok => setTimeout(ok, 300));
      const native = await readDraft(cardId && id), text = JSON.stringify(native);
      if (!native) throw new Error("没有找到正在编辑的角色卡");
      if (text === last) return native;
      last = text;
    }
  };
  const act = async (job: () => Promise<unknown>) => { setBusy(true); setError(""); try { await job(); } catch (e) { setError(why(e)); } setBusy(false); };
  const save = () => act(async () => {
    const native = await current(), card = await fromBuilder(native, before.current);
    if (!cardId) {
      const name = card.identity.character_name || "新角色";
      await openImporter({ files: [new File([JSON.stringify(card)], `${name}.json`)], itemId: params.get("itemId") ?? undefined });
      return close();
    }
    await saveCard(card, { replace: cardId });
    void OBR.notification.show(`已保存 ${card.identity.character_name}`, "SUCCESS");
    return close();
  });
  const exit = () => act(async () => {
    if (!src) return close();
    const native = await current().catch(() => null);
    if (cardId && (!native || content(native) !== saved.current)) leave(true); else await close();
  });

  return <div class="panel col editor">
    <header class="head" style={{ cursor: "default" }}>
      <h1 class="serif">{cardId ? "编辑角色卡" : "新建角色卡"}</h1>
      {error && <span class="error" role="alert">{error}</span>}
      {leaving ? <><span>还没有保存</span><button class="btn" onClick={() => void close()}>不保存</button><button class="btn" onClick={() => leave(false)}>继续编辑</button></>
        : <button class="btn" disabled={busy || !src} onClick={() => act(async () => downloadXlsx(await fromBuilder(await current(), before.current)))}>导出 Excel</button>}
      <button class="btn main" disabled={busy || !src} onClick={() => void save()}>{cardId ? "保存" : "导入房间"}</button>
      <button class="icon" title="关闭" aria-label="关闭" disabled={busy} onClick={() => void exit()}><Icon name="close" /></button>
    </header>
    {src && <iframe ref={frame} src={src} title="车卡" />}
  </div>;
}
const App = () => useReady() ? <Editor /> : null;
render(<App />, document.getElementById("root")!);

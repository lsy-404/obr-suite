import OBR from "@owlbear-rodeo/sdk";
import {characterDirectory} from './directory';
import { openImporter } from "./importer";
import { applyI18nDom, t } from "../../i18n";
import { getLocalLang } from "../../state";
import { bindCard, INIT_DEXMOD_META, RESOURCES_BACKUP_KEY, type Repair } from "./bind";
import { restoreResourceIdBackup } from "../resourceTracker/storage";
import { CLOUD_ORIGIN } from "../../cloud";

const lang = getLocalLang();
const tt = (k: Parameters<typeof t>[1]) => t(lang, k);

const MODAL_ID = "com.obr-suite/cc-bind-picker";
const BIND_META = "com.character-cards/boundCardId";
const SCENE_META_KEY = "com.character-cards/list";
// Initiative module's per-token DEX-modifier metadata key. Mirrored
// here so binding a card automatically populates the value the
// initiative tracker uses for its tiebreaker / final-value math.
// (Source of truth lives in `modules/initiative/utils/metadata.ts`.)

interface CardEntry {
  id: string;
  name: string;
  uploader: string;
  uploaded_at: string;
  url: string;
}

const params = new URLSearchParams(location.search);
const itemId = params.get("itemId");

const listEl = document.getElementById("list") as HTMLDivElement;
const curEl = document.getElementById("cur") as HTMLDivElement;
const unbindBtn = document.getElementById("unbind") as HTMLButtonElement;

function escapeHtml(s: string) {
  return String(s).replace(/[&<>"']/g, (c) =>
    ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]!)
  );
}

async function getCards(): Promise<CardEntry[]> {
  try {
    const [scene,room] = await Promise.all([OBR.scene.getMetadata(),OBR.room.getMetadata()]);
    return characterDirectory(scene,room).map(entry=>({...entry,name:entry.name||entry.id,uploader:entry.uploader||'',uploaded_at:entry.uploaded_at||'',url:entry.url||''}));
  } catch {
    return [];
  }
}

async function getCurrentBinding(): Promise<string | null> {
  if (!itemId) return null;
  try {
    const items = await OBR.scene.items.getItems([itemId]);
    const m = items[0]?.metadata?.[BIND_META];
    return typeof m === "string" ? m : null;
  } catch {
    return null;
  }
}

async function fetchCard(cardId: string): Promise<unknown> {
  const room = (OBR.room?.id || "default").replace(/[^a-zA-Z0-9_-]/g, "_");
  const res = await fetch(`${CLOUD_ORIGIN}/characters/${encodeURIComponent(room)}/${encodeURIComponent(cardId)}/data.json`).catch(() => null);
  return res?.ok ? res.json().catch(() => null) : null;
}

async function bindTo(cardId: string | null) {
  if (!itemId) return;
  if(await OBR.player.getRole()!=='GM'||!await OBR.scene.isReady())return;
  if(cardId&&!(await getCards()).some(card=>card.id===cardId))return;
  const card = cardId ? await fetchCard(cardId) : null;
  let repairLog: Repair[] = [];
  try {
    if(await OBR.player.getRole()!=='GM'||!await OBR.scene.isReady())return;
    if(cardId&&!(await getCards()).some(card=>card.id===cardId))return;
    await OBR.scene.items.updateItems([itemId], (drafts) => {
      const d = drafts[0];
      if (!d) return;
      if (cardId) {
        repairLog = bindCard(d, cardId, card);
      } else {
        delete d.metadata[BIND_META];
        // Unbind also clears the auto-prefilled bonus — the user
        // can re-bind to a different card or set it manually via
        // the initiative panel. Bubbles metadata is intentionally
        // LEFT as-is so the DM doesn't lose mid-session HP edits
        // when temporarily unbinding to swap cards.
        delete d.metadata[INIT_DEXMOD_META];
      }
    });
    if (repairLog.length > 0) {
      for (const rep of repairLog) {
        console.info("[character-cards] resource-id repair", { itemId, ...rep });
      }
      console.info(
        `[character-cards] resource-id repair: ${repairLog.length} entr${repairLog.length === 1 ? "y" : "ies"} repaired on ${itemId} (backup at ${RESOURCES_BACKUP_KEY})`,
      );
    }
    // Toast removed per user feedback — actions are visible enough on
    // the modal that closes itself.
  } catch (e) {
    console.error("[character-cards] bind failed", e);
  }
  try { await OBR.modal.close(MODAL_ID); } catch {}
}

OBR.onReady(async () => {
  applyI18nDom(lang);
  if(await OBR.player.getRole()!=='GM'){listEl.textContent=lang==='zh'?'只有 GM 可以管理棋子绑定。':'Only the GM can manage token bindings.';return;}
  const [cards, boundId] = await Promise.all([getCards(), getCurrentBinding()]);

  // 撤销 ID 修复 — shown only when this token carries the pre-repair
  // backup written by a previous bind's resource-id repair.
  if (itemId) {
    try {
      const [tok] = await OBR.scene.items.getItems([itemId]);
      const hasBackup = !!(tok?.metadata as any)?.[RESOURCES_BACKUP_KEY];
      if (hasBackup) {
        const btn = document.createElement("button");
        btn.type = "button";
        btn.id = "undo-idfix";
        btn.textContent = lang === "zh" ? "撤销 ID 修复" : "Undo ID repair";
        btn.title = lang === "zh"
          ? "仅把资源 ID 恢复为修复前的旧 ID（含旧的重复/空 ID）；当前数值、修复后新增的资源全部保留。"
          : "Reverts only the resource IDs to their pre-repair values (including the old duplicate/empty ids); current values and resources added since the repair are kept.";
        btn.style.cssText = unbindBtn.style.cssText;
        btn.addEventListener("click", async () => {
          const confirmMsg = lang === "zh"
            ? "确认撤销 ID 修复？\n\n仅恢复资源 ID 为旧值（旧的重复/空 ID 会回来，相关计数可能重新串联）。数值和新增资源不受影响。"
            : "Undo the ID repair?\n\nOnly resource IDs revert to their old values (the old duplicate/empty ids return, so affected trackers may cross-link again). Values and added resources are untouched.";
          if (!window.confirm(confirmMsg)) return;
          if(await OBR.player.getRole()!=='GM'||!await OBR.scene.isReady())return;
          btn.disabled = true;
          const n = await restoreResourceIdBackup(itemId);
          const msg = n === null
            ? (lang === "zh" ? "撤销失败，请查看控制台。" : "Undo failed — see console.")
            : (lang === "zh" ? `已恢复 ${n} 条资源的旧 ID。` : `Reverted ${n} resource id${n === 1 ? "" : "s"}.`);
          try { await OBR.notification.show(msg, n === null ? "ERROR" : "SUCCESS"); } catch {}
          if (n !== null) btn.remove();
          else btn.disabled = false;
        });
        unbindBtn.insertAdjacentElement("afterend", btn);
        btn.style.display = "inline-block";
      }
    } catch (e) {
      console.warn("[character-cards] backup-key probe failed", e);
    }
  }

  if (boundId) {
    const boundCard = cards.find((c) => c.id === boundId);
    curEl.textContent = boundCard
      ? `${tt("ccBindCurrent")}: ${boundCard.name}`
      : `${tt("ccBindCurrent")}: ${tt("ccBindCardDeleted")}`;
    unbindBtn.style.display = "inline-block";
    unbindBtn.addEventListener("click", () => bindTo(null));
  }

  if (cards.length === 0) {
    listEl.innerHTML = `<div class="empty">${tt("ccBindNoCards")}<br><button class="import">${tt("ccPanelImport")}</button></div>`;
    listEl.querySelector("button")!.addEventListener("click", () => { void openImporter({ itemId: itemId ?? undefined }); void OBR.modal.close(MODAL_ID); });
    return;
  }

  listEl.innerHTML = "";
  for (const c of cards) {
    const el = document.createElement("div");
    el.className = "card" + (c.id === boundId ? " cur" : "");
    el.innerHTML = `<span class="n">${escapeHtml(c.name)}</span><span class="m">${escapeHtml(c.uploader || "")}</span>`;
    el.addEventListener("click", () => bindTo(c.id));
    listEl.appendChild(el);
  }
});

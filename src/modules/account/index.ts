import OBR from "@owlbear-rodeo/sdk";
import { BC_ACCOUNT_CHANGED, ROOM_KEY, cloudJson, cloudSession, roomPath } from "../../cloud";
import { assetUrl } from "../../asset-base";

const BC_ACCOUNT_OPEN = "com.obr-suite/account-open";
const MODAL_ID = "com.obr-suite/account";

export function openAccount(): void {
  void OBR.broadcast.sendMessage(BC_ACCOUNT_OPEN, {}, { destination: "LOCAL" }).catch(() => {});
}

export function setupAccount(): void {
  let claiming = false;
  let failedFor: string | null = null;

  async function claim(): Promise<void> {
    const uid = cloudSession()?.user.uid;
    if (claiming || !uid || uid === failedFor) return;
    claiming = true;
    try {
      if (await OBR.player.getRole() !== "GM") return;
      if (typeof (await OBR.room.getMetadata())[ROOM_KEY] === "string") return;
      const { key } = await cloudJson<{ key: string }>(`${roomPath()}/claim`, { method: "POST" });
      await OBR.room.setMetadata({ [ROOM_KEY]: key });
    } catch (error) {
      // 同一账户不再重试，避免每次房间数据变化都请求一次
      failedFor = uid;
      console.warn("[account] room claim failed", error);
    } finally {
      claiming = false;
    }
  }

  OBR.broadcast.onMessage(BC_ACCOUNT_OPEN, () => {
    void OBR.modal.open({ id: MODAL_ID, url: assetUrl("account.html"), width: 300, height: 340 });
  });
  OBR.broadcast.onMessage(BC_ACCOUNT_CHANGED, () => { failedFor = null; void claim(); });
  OBR.player.onChange(() => void claim());
  OBR.room.onMetadataChange(() => void claim());
  void claim();
}

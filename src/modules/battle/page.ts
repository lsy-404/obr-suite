import OBR, { type Item } from "@owlbear-rodeo/sdk";
import { useEffect, useRef, useState } from "preact/hooks";
import "./battle.css";
import { readPlugins, rulesOf, type Rules } from "./rules";
import { BC_COMMAND, BC_STATE, BC_STATE_QUERY, type BarState, type Command, type Unit } from "./types";
import { isUnit, loadCard, loadUnit, loadUnits, readWorld } from "./unit";

export const send = (command: Command) => void OBR.broadcast.sendMessage(BC_COMMAND, command, { destination: "LOCAL" });

export function useReady(): boolean {
  const [ready, set] = useState(false);
  useEffect(() => OBR.onReady(() => set(true)), []);
  return ready;
}

export function useBarState(): BarState | null {
  const [state, set] = useState<BarState | null>(null);
  useEffect(() => {
    const off = OBR.broadcast.onMessage(BC_STATE, e => set(e.data as BarState));
    void OBR.broadcast.sendMessage(BC_STATE_QUERY, {}, { destination: "LOCAL" });
    return off;
  }, []);
  return state;
}

export interface Shown { unit: Unit; rules: Rules }
/** Follows one token; reloads only when that token, the scene data or its card changes. */
export function useUnit(id: string | null): Shown | null {
  const [shown, set] = useState<Shown | null>(null), seen = useRef("");
  useEffect(() => {
    if (!id) { set(null); return; }
    let live = true, run = 0;
    seen.current = "";
    const read = async (rows?: Item[]) => {
      const item = (rows ?? await OBR.scene.items.getItems([id])).find(i => i.id === id), mark = JSON.stringify([item?.metadata, item?.visible, item?.name]);
      if (!live || mark === seen.current) return;
      seen.current = mark;
      const turn = ++run;
      if (!item) return set(null);
      const world = await readWorld(), rules = rulesOf(readPlugins(world.metadata)), unit = await loadUnit(item, world, rules);
      if (live && turn === run) set({ unit, rules });
    };
    const again = () => { seen.current = ""; void read(); };
    void read();
    const offs = [
      OBR.scene.items.onChange(rows => void read(rows)),
      OBR.scene.onMetadataChange(again),
      OBR.broadcast.onMessage("com.obr-suite/cc-card-updated", e => { const card = (e.data as any)?.cardId; if (card) void loadCard(card, true).catch(() => {}).then(again); }),
    ];
    return () => { live = false; offs.forEach(off => off()); };
  }, [id]);
  return shown;
}

/** Every creature token on the scene. */
export function useUnits(): Unit[] {
  const [units, set] = useState<Unit[]>([]);
  useEffect(() => {
    let run = 0;
    const read = async () => {
      const turn = ++run, [items, world] = await Promise.all([OBR.scene.items.getItems(isUnit), readWorld()]), rows = await loadUnits(items, world, rulesOf(readPlugins(world.metadata)));
      if (turn === run) set(rows);
    };
    void read();
    const offs = [OBR.scene.items.onChange(() => void read()), OBR.scene.onMetadataChange(() => void read())];
    return () => { run = -1; offs.forEach(off => off()); };
  }, []);
  return units;
}

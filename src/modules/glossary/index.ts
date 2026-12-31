import OBR from "@owlbear-rodeo/sdk";
import { assetUrl } from "../../asset-base";

export const GLOSSARY_ID = "com.obr-suite/glossary";
export const BC_GLOSSARY_OPEN = `${GLOSSARY_ID}/open`;
export const BC_GLOSSARY_SHOW = `${GLOSSARY_ID}/show`;
const WIDTH = 380, HEIGHT = 340, GAP = 8;

let unsubscribe: (() => void) | undefined;
let queue = Promise.resolve();

export function openTerm(name: string): void {
  void OBR.broadcast.sendMessage(BC_GLOSSARY_OPEN, { term: name }, { destination: "LOCAL" }).catch(error => console.warn("[glossary] open failed", error));
}

async function show(term: string): Promise<void> {
  if (await OBR.popover.getHeight(GLOSSARY_ID) !== undefined) {
    await OBR.broadcast.sendMessage(BC_GLOSSARY_SHOW, { term }, { destination: "LOCAL" });
    return;
  }
  const [vw, vh] = await Promise.all([OBR.viewport.getWidth(), OBR.viewport.getHeight()]);
  await OBR.popover.open({
    id: GLOSSARY_ID, url: assetUrl(`glossary.html?${new URLSearchParams({ term })}`),
    width: Math.min(WIDTH, vw - GAP * 2), height: Math.min(HEIGHT, vh - GAP * 2),
    anchorReference: "POSITION", anchorPosition: { left: vw - GAP, top: Math.round(vh / 2) },
    anchorOrigin: { horizontal: "RIGHT", vertical: "CENTER" }, transformOrigin: { horizontal: "RIGHT", vertical: "CENTER" },
    hidePaper: true, disableClickAway: true, marginThreshold: GAP,
  });
}

export function setupGlossary(): void {
  unsubscribe ??= OBR.broadcast.onMessage(BC_GLOSSARY_OPEN, event => {
    const term = (event.data as { term?: unknown } | undefined)?.term;
    if (typeof term !== "string" || !term) return;
    queue = queue.then(() => show(term)).catch(error => console.warn("[glossary] popover failed", error));
  });
}

export async function teardownGlossary(): Promise<void> {
  unsubscribe?.();
  unsubscribe = undefined;
  await queue;
  await OBR.popover.close(GLOSSARY_ID);
}

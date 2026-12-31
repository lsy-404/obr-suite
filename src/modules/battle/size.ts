export const PHONE = 700, BAR_W = 1129, SLOT = 48, GAP = 3, MAX_ROWS = 4;
const ROWS = "com.obr-suite/battle/bar-rows";
export const barRows = (): number => { try { return Math.max(1, Math.min(MAX_ROWS, Number(localStorage.getItem(ROWS)) || 2)); } catch { return 2; } };
export const saveRows = (rows: number) => { try { localStorage.setItem(ROWS, String(rows)); } catch {} };
export const barHeight = (viewportWidth: number): number => barRows() * (SLOT + GAP) + (viewportWidth < PHONE ? 118 : 84);

import OBR from "@owlbear-rodeo/sdk";

export const CLOUD_ORIGIN = location.origin;
export const ROOM_KEY = "com.obr-suite/cloud-key";
export const BC_ACCOUNT_CHANGED = "com.obr-suite/account-changed";
const LS_SESSION = "obr-suite/session";

export interface CloudSession { token: string; exp: number; user: { uid: string; name: string } }

export function cloudSession(): CloudSession | null {
  try {
    const value = JSON.parse(localStorage.getItem(LS_SESSION) ?? "null") as CloudSession | null;
    return value && value.exp > Date.now() ? value : null;
  } catch { return null; }
}

export function setCloudSession(value: CloudSession | null): void {
  if (value) localStorage.setItem(LS_SESSION, JSON.stringify(value));
  else localStorage.removeItem(LS_SESSION);
  void OBR.broadcast.sendMessage(BC_ACCOUNT_CHANGED, {}, { destination: "LOCAL" }).catch(() => {});
}

export class CloudError extends Error {
  constructor(message: string, readonly status: number) { super(message); }
}

/** Same signature as fetch; adds the session and the room key held in room metadata. */
export async function cloudFetch(path: string, init: RequestInit = {}): Promise<Response> {
  const headers = new Headers(init.headers), session = cloudSession();
  if (session) headers.set("Authorization", `Bearer ${session.token}`);
  try {
    const key = (await OBR.room.getMetadata())[ROOM_KEY];
    if (typeof key === "string") headers.set("X-Room-Key", key);
  } catch {}
  return fetch(new URL(path, CLOUD_ORIGIN), { ...init, headers });
}

export async function cloudJson<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await cloudFetch(path, init);
  const body = await response.json().catch(() => ({})) as T & { error?: string };
  if (!response.ok) throw new CloudError(body.error ?? `HTTP ${response.status}`, response.status);
  return body;
}

export interface CloudConfig { password: { register: boolean } | null; sso: { name: string } | null; guests: boolean }
let config: Promise<CloudConfig> | null = null;
export function cloudConfig(): Promise<CloudConfig> {
  if (!config) {
    config = cloudJson<CloudConfig>("/api/auth/config");
    config.catch(() => { config = null; });
  }
  return config;
}

/** Whether this client may read and write the shared data of the current room. */
export async function roomLinked(): Promise<boolean> {
  if (typeof (await OBR.room.getMetadata())[ROOM_KEY] !== "string") return false;
  return !!cloudSession() || await cloudConfig().then(c => c.guests, () => false);
}

export const roomPath = (): string => `/api/rooms/${encodeURIComponent(OBR.room.id)}`;

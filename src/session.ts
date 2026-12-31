export const ROOM_KEY = "com.obr-suite/cloud-key";
const LS_SESSION = "obr-suite/session";

export interface CloudSession { token: string; exp: number; user: { uid: string; name: string } }
export interface CloudConfig { password: { register: boolean } | null; sso: { name: string } | null; guests: boolean }

export function cloudSession(): CloudSession | null {
  try {
    const value = JSON.parse(localStorage.getItem(LS_SESSION) ?? "null") as CloudSession | null;
    return value && value.exp > Date.now() ? value : null;
  } catch { return null; }
}
export function setCloudSession(value: CloudSession | null): void {
  if (value) localStorage.setItem(LS_SESSION, JSON.stringify(value));
  else localStorage.removeItem(LS_SESSION);
}

export class CloudError extends Error {
  constructor(message: string, readonly status: number) { super(message); }
}
export async function readJson<T>(response: Response): Promise<T> {
  const body = await response.json().catch(() => ({})) as T & { error?: string };
  if (!response.ok) throw new CloudError(body.error ?? `HTTP ${response.status}`, response.status);
  return body;
}
/** Request with the signed-in session and, inside a room, the room key. */
export async function request<T>(path: string, init: RequestInit = {}, roomKey?: string): Promise<T> {
  const headers = new Headers(init.headers), session = cloudSession();
  if (session) headers.set("Authorization", `Bearer ${session.token}`);
  if (roomKey) headers.set("X-Room-Key", roomKey);
  if (typeof init.body === "string") headers.set("Content-Type", "application/json");
  return readJson<T>(await fetch(path, { ...init, headers }));
}

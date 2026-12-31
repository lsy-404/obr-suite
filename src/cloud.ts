import OBR from "@owlbear-rodeo/sdk";
import { ROOM_KEY, cloudSession, readJson } from "./session";

export const CLOUD_ORIGIN = location.origin;

/** Same signature as fetch; adds the session and the room key held in room metadata. */
export async function cloudFetch(path: string, init: RequestInit = {}): Promise<Response> {
  const headers = new Headers(init.headers), session = cloudSession(), key = (await OBR.room.getMetadata())[ROOM_KEY];
  if (session) headers.set("Authorization", `Bearer ${session.token}`);
  if (typeof key === "string") headers.set("X-Room-Key", key);
  return fetch(new URL(path, CLOUD_ORIGIN), { ...init, headers });
}
export async function cloudJson<T>(path: string, init?: RequestInit): Promise<T> {
  return readJson<T>(await cloudFetch(path, init));
}

export const roomPath = (): string => `/api/rooms/${encodeURIComponent(OBR.room.id)}`;

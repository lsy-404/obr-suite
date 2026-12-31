import { render } from "preact";
import { useEffect, useState } from "preact/hooks";
import { cloudSession, request, setCloudSession, type CloudConfig } from "../session";
import { Lobby } from "./lobby";
import { SignIn } from "./signin";
import { Room } from "./room";
import "./table.css";

const GUEST = "obr-suite/guest";
interface Guest { id: string; name: string }
const readGuest = (): Guest | null => { try { return JSON.parse(localStorage.getItem(GUEST) ?? "null"); } catch { return null; } };
const roomOf = () => /^#([a-z0-9]{8,64})$/.exec(location.hash)?.[1] ?? "";

function App() {
  const [config, setConfig] = useState<CloudConfig | null>(null), [error, setError] = useState(""), [signed, setSigned] = useState(!!cloudSession()), [guest, setGuest] = useState(readGuest);
  const room = roomOf();
  useEffect(() => { void request<CloudConfig>("/api/auth/config").then(setConfig, e => setError(e.message)); }, []);
  if (error) return <div class="sheet"><p>{error}</p><button onClick={() => location.reload()}>重试</button></div>;
  if (!config) return null;
  const visitor = room && !signed && config.guests ? guest : null;
  if (!signed && !visitor) return <SignIn config={config} onDone={() => setSigned(true)} onGuest={room && config.guests ? name => {
    const next = { id: guest?.id ?? [...crypto.getRandomValues(new Uint8Array(16))].map(b => b.toString(16).padStart(2, "0")).join(""), name };
    localStorage.setItem(GUEST, JSON.stringify(next));
    setGuest(next);
  } : undefined} />;
  if (!room) return <Lobby onSignOut={() => setSigned(false)} />;
  return <Room id={room} guest={visitor} onDenied={() => { setCloudSession(null); setSigned(false); }} />;
}

// 换房间时整页重载，保证上一个房间的后台页面全部退出
addEventListener("hashchange", () => location.reload());
render(<App />, document.getElementById("app")!);

import { useEffect, useRef, useState } from "preact/hooks";
import { request, setCloudSession, type CloudConfig, type CloudSession } from "../session";

const base64Url = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const post = (body: object): RequestInit => ({ method: "POST", body: JSON.stringify(body) });

export function SignIn({ config, onDone, onGuest }: { config: CloudConfig; onDone: () => void; onGuest?: (name: string) => void }) {
  const [name, setName] = useState(""), [password, setPassword] = useState(""), [message, setMessage] = useState(""), [busy, setBusy] = useState(false), [guest, setGuest] = useState("");
  const attempt = useRef(0);
  useEffect(() => () => { attempt.current++; }, []);
  const enter = (session: CloudSession) => { setCloudSession(session); onDone(); };
  const submit = async (action: "login" | "register") => {
    if (!name.trim() || !password) return setMessage("请填写用户名和密码");
    setBusy(true); setMessage("");
    try { enter(await request<CloudSession>(`/api/auth/${action}`, post({ name, password }))); }
    catch (error) { setMessage((error as Error).message); setBusy(false); }
  };
  const sso = async () => {
    // 弹窗必须在点击事件里同步打开
    const popup = open("", "obr-suite-sso", "width=480,height=680");
    if (!popup) return setMessage("弹窗被拦截");
    popup.opener = null;
    const current = ++attempt.current, verifier = base64Url(crypto.getRandomValues(new Uint8Array(32)));
    const ticket = base64Url(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier))));
    popup.location.href = new URL(`/api/auth/sso?ticket=${ticket}`, location.origin).href;
    setMessage("请在弹窗中完成登录");
    const deadline = Date.now() + 10 * 60_000;
    while (current === attempt.current && Date.now() < deadline) {
      await new Promise(done => setTimeout(done, 2000));
      try {
        const response = await fetch("/api/auth/sso/claim", { ...post({ verifier }), headers: { "Content-Type": "application/json" } });
        if (current !== attempt.current) return;
        if (response.status === 200) return enter(await response.json() as CloudSession);
        if (response.status !== 202) break;
      } catch {}
    }
    if (current === attempt.current) setMessage("登录未完成");
  };
  return <div class="sheet signin">
    <h1>全能套装</h1>
    {config.sso && <button class="primary" onClick={() => void sso()}>{config.sso.name}</button>}
    {config.password && <form onSubmit={e => { e.preventDefault(); void submit("login"); }}>
      <input value={name} onInput={e => setName(e.currentTarget.value)} placeholder="用户名" aria-label="用户名" autocomplete="username" maxLength={24} />
      <input value={password} onInput={e => setPassword(e.currentTarget.value)} type="password" placeholder="密码" aria-label="密码" autocomplete="current-password" />
      <div class="row"><button class={config.sso ? "" : "primary"} disabled={busy}>登录</button>{config.password.register && <button type="button" disabled={busy} onClick={() => void submit("register")}>注册</button>}</div>
    </form>}
    {onGuest && <form class="guest" onSubmit={e => { e.preventDefault(); if (guest.trim()) onGuest(guest.trim()); }}>
      <input value={guest} onInput={e => setGuest(e.currentTarget.value)} placeholder="访客名字" aria-label="访客名字" maxLength={24} /><button>以访客进入</button>
    </form>}
    <p class="message" role="alert">{message}</p>
  </div>;
}

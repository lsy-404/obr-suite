import OBR from "@owlbear-rodeo/sdk";
import { CloudError, cloudConfig, cloudJson, cloudSession, setCloudSession, type CloudSession } from "./cloud";

const el = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const form = el<HTMLFormElement>("form");
const nameInput = el<HTMLInputElement>("name");
const passwordInput = el<HTMLInputElement>("password");
const ssoButton = el<HTMLButtonElement>("sso");
const message = el("message");
let attempt = 0;

const show = (text: string) => { message.textContent = text; };
const post = (body: object): RequestInit => ({ method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });

function render(): void {
  const session = cloudSession();
  form.hidden = !!session;
  el("account").hidden = !session;
  el("who").textContent = session?.user.name ?? "";
}

function signedIn(session: CloudSession): void {
  setCloudSession(session);
  passwordInput.value = "";
  show("");
  render();
}

async function submit(action: "login" | "register"): Promise<void> {
  if (!form.reportValidity()) return;
  show("");
  try {
    signedIn(await cloudJson<CloudSession>(`/api/auth/${action}`, post({ name: nameInput.value, password: passwordInput.value })));
  } catch (error) {
    show(error instanceof Error ? error.message : String(error));
  }
}

const base64Url = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

async function sso(): Promise<void> {
  // 弹窗必须在点击事件里同步打开
  const popup = window.open("", "obr-suite-sso", "width=480,height=640");
  if (!popup) return show("弹窗被拦截");
  popup.opener = null;
  const current = ++attempt;
  const verifier = base64Url(crypto.getRandomValues(new Uint8Array(32)));
  const ticket = base64Url(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier))));
  popup.location.href = new URL(`/api/auth/sso?ticket=${ticket}`, location.origin).href;
  show("请在弹窗中完成登录");
  const deadline = Date.now() + 10 * 60_000;
  while (current === attempt && Date.now() < deadline) {
    await new Promise(resolve => setTimeout(resolve, 2000));
    try {
      const response = await fetch("/api/auth/sso/claim", post({ verifier }));
      if (response.status === 200) return signedIn(await response.json() as CloudSession);
      if (response.status !== 202) break;
    } catch {}
  }
  if (current === attempt) show("登录未完成");
}

form.addEventListener("submit", event => { event.preventDefault(); void submit("login"); });
el("register").addEventListener("click", () => void submit("register"));
ssoButton.addEventListener("click", () => void sso());
el("logout").addEventListener("click", () => { attempt++; setCloudSession(null); show(""); render(); });

OBR.onReady(() => {
  el("close").addEventListener("click", () => void OBR.modal.close("com.obr-suite/account"));
  render();
  void cloudConfig().then(({ password, sso }) => {
    form.querySelector("fieldset")!.hidden = !password;
    el("register").hidden = !password?.register;
    ssoButton.hidden = !sso;
    ssoButton.textContent = sso?.name ?? "";
    ssoButton.classList.toggle("primary", !password);
  }).catch(error => show(error instanceof Error ? error.message : String(error)));
  if (cloudSession()) void cloudJson("/api/auth/me").catch(error => {
    if (error instanceof CloudError && error.status === 401) { setCloudSession(null); render(); }
  });
});

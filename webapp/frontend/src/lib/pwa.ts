import { create } from "zustand";
import { post } from "./api";

/** Install prompt (Chromium) and service worker; Web Push subscription for alarm notifications. */
interface InstallState {
  prompt: any | null;
  installed: boolean;
}
export const useInstall = create<InstallState>(() => ({
  prompt: null,
  installed: typeof window !== "undefined" && window.matchMedia("(display-mode: standalone)").matches,
}));

export function registerServiceWorker() {
  if (__DEMO__ || !("serviceWorker" in navigator)) return;
  window.addEventListener("load", () => {
    navigator.serviceWorker.register("/sw.js").catch(() => {});
  });
  window.addEventListener("beforeinstallprompt", (e) => {
    e.preventDefault();
    useInstall.setState({ prompt: e });
  });
  window.addEventListener("appinstalled", () => useInstall.setState({ prompt: null, installed: true }));
}

export async function install() {
  const p = useInstall.getState().prompt;
  if (!p) return false;
  p.prompt();
  const r = await p.userChoice;
  useInstall.setState({ prompt: null });
  return r?.outcome === "accepted";
}

export const pushSupported = () =>
  !__DEMO__ && "serviceWorker" in navigator && "PushManager" in window && "Notification" in window;

function keyBytes(b64url: string): Uint8Array {
  const pad = "=".repeat((4 - (b64url.length % 4)) % 4);
  const raw = atob((b64url + pad).replace(/-/g, "+").replace(/_/g, "/"));
  return Uint8Array.from(raw, (c) => c.charCodeAt(0));
}

export async function currentSubscription(): Promise<PushSubscription | null> {
  if (!pushSupported()) return null;
  const reg = await navigator.serviceWorker.ready;
  return reg.pushManager.getSubscription();
}

export async function subscribePush(publicKey: string, minSev: string): Promise<void> {
  const perm = await Notification.requestPermission();
  if (perm !== "granted") throw new Error("Notifications are blocked for this site in the browser settings.");
  const reg = await navigator.serviceWorker.ready;
  let sub = await reg.pushManager.getSubscription();
  if (!sub) {
    sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: keyBytes(publicKey) as BufferSource });
  }
  const json = sub.toJSON();
  await post("/api/push/subscribe", { endpoint: json.endpoint, keys: json.keys, min_sev: minSev });
}

export async function unsubscribePush(): Promise<void> {
  const sub = await currentSubscription();
  if (!sub) return;
  await post("/api/push/unsubscribe", { endpoint: sub.endpoint }).catch(() => {});
  await sub.unsubscribe();
}

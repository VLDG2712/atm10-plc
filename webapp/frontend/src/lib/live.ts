import { demoLive, demoStop } from "../demo/bridge";
import { useStore } from "./store";
import { toast } from "sonner";
import { alarmSound } from "./sound";

/** The browser's live connection: one websocket, snapshot first, then deltas. */
let ws: WebSocket | null = null;
let backoff = 800;
let pingTimer: number | undefined;
let retryTimer: number | undefined;
let stopped = false;

export function handleMessage(m: any) {
  const s = useStore.getState();
  switch (m.type) {
    case "snapshot":
      s.hydrate(m);
      break;
    case "device": {
      const known = s.devices[m.device.id];
      s.applyDevice(m.device);
      if (known?.status === "pending" && m.device.status !== "pending") toast.dismiss(`join-${m.device.id}`);
      if (!known && m.device.status === "pending") {
        toast(`${m.device.name || "A computer"} asks to join`, {
          id: `join-${m.device.id}`,
          description: `Computer #${m.device.cid ?? "?"}${m.device.label ? ` "${m.device.label}"` : ""} is waiting for your approval.`,
          action: { label: "Review", onClick: () => window.dispatchEvent(new CustomEvent("atp:navigate", { detail: "/devices" })) },
          duration: 12000,
        });
      }
      break;
    }
    case "state":
      s.applyState(m.id, m.state, m.t);
      break;
    case "device_removed":
      s.removeDevice(m.id);
      break;
    case "alarms": {
      const before = new Set(s.alarms.filter((a) => a.active && !a.acked).map((a) => a.key));
      s.setAlarms(m.alarms, m.counts);
      const fresh = m.alarms.filter((a: any) => a.active && !a.acked && !a.shelved && !before.has(a.key));
      if (fresh.length) alarmSound(fresh.some((a: any) => a.sev === "critical") ? "critical" : "warning");
      break;
    }
    case "events":
      s.pushEvents(m.id, m.events);
      break;
    case "audit":
      s.pushAudit(m.entry);
      break;
    case "adoption":
      s.setAdoption(m.adoption);
      break;
  }
}

function connect() {
  if (stopped) return;
  if (__DEMO__) {
    demoLive(handleMessage);
    useStore.getState().setConn("live");
    return;
  }
  useStore.getState().setConn("connecting");
  const url = `${location.protocol === "https:" ? "wss" : "ws"}://${location.host}/ws/ui`;
  const sock = new WebSocket(url);
  ws = sock;
  sock.onopen = () => {
    backoff = 800;
    useStore.getState().setConn("live");
    window.clearInterval(pingTimer);
    pingTimer = window.setInterval(() => sock.readyState === 1 && sock.send('{"type":"ping"}'), 25000);
  };
  sock.onmessage = (e) => {
    try {
      handleMessage(JSON.parse(e.data));
    } catch {
      /* ignore a bad frame */
    }
  };
  sock.onclose = (e) => {
    window.clearInterval(pingTimer);
    if (ws !== sock) return;
    ws = null;
    useStore.getState().setConn("down");
    if (e.code === 4401) {
      useStore.getState().setAuth(null);
      return;
    }
    retryTimer = window.setTimeout(connect, backoff);
    backoff = Math.min(backoff * 1.8, 15000);
  };
}

export function startLive() {
  stopped = false;
  if (ws || __DEMO__ && useStore.getState().conn === "live") return;
  connect();
}

export function stopLive() {
  stopped = true;
  if (__DEMO__) {
    demoStop();
    useStore.getState().setConn("connecting");
    return;
  }
  window.clearTimeout(retryTimer);
  window.clearInterval(pingTimer);
  const s = ws;
  ws = null;
  s?.close();
}

// phones kill sockets in the background: reconnect right away when we come back
if (typeof window !== "undefined" && !__DEMO__) {
  const kick = () => {
    if (!stopped && (!ws || ws.readyState > 1)) {
      window.clearTimeout(retryTimer);
      backoff = 800;
      connect();
    }
  };
  window.addEventListener("online", kick);
  document.addEventListener("visibilitychange", () => document.visibilityState === "visible" && kick());
}

import { create } from "zustand";
import type { Adoption, Alarm, AlarmCounts, AuditEntry, Device, DeviceEvent, DeviceState, ServerInfo, User } from "./types";

export type Conn = "connecting" | "live" | "down";

interface Store {
  me: User | null;
  server: ServerInfo | null;
  authChecked: boolean;
  conn: Conn;
  devices: Record<string, Device>;
  alarms: Alarm[];
  counts: AlarmCounts;
  adoption: Adoption | null;
  feed: DeviceEvent[];
  audit: AuditEntry[];
  beats: Record<string, number>;
  setAuth: (me: User | null, server?: ServerInfo | null) => void;
  setConn: (c: Conn) => void;
  hydrate: (s: { me: User; devices: Device[]; alarms: Alarm[]; counts: AlarmCounts; adoption: Adoption | null }) => void;
  applyDevice: (d: Device) => void;
  applyState: (id: string, state: DeviceState, t: number) => void;
  removeDevice: (id: string) => void;
  setAlarms: (alarms: Alarm[], counts: AlarmCounts) => void;
  pushEvents: (id: string, events: DeviceEvent[]) => void;
  seedFeed: (events: DeviceEvent[]) => void;
  pushAudit: (e: AuditEntry) => void;
  setAdoption: (a: Adoption) => void;
}

const EMPTY_COUNTS: AlarmCounts = { critical: 0, warning: 0, info: 0, unacked: 0, shelved: 0 };

export const useStore = create<Store>((set) => ({
  me: null,
  server: null,
  authChecked: false,
  conn: "connecting",
  devices: {},
  alarms: [],
  counts: EMPTY_COUNTS,
  adoption: null,
  feed: [],
  audit: [],
  beats: {},
  setAuth: (me, server) => set((s) => ({ me, server: server === undefined ? s.server : server, authChecked: true })),
  setConn: (conn) => set({ conn }),
  hydrate: (snap) =>
    set(() => {
      const devices: Record<string, Device> = {};
      for (const d of snap.devices) devices[d.id] = d;
      return { me: snap.me, devices, alarms: snap.alarms, counts: snap.counts, adoption: snap.adoption };
    }),
  applyDevice: (d) =>
    set((s) => {
      const prev = s.devices[d.id];
      return { devices: { ...s.devices, [d.id]: { ...prev, ...d, state: d.state !== undefined ? d.state : prev?.state } } };
    }),
  applyState: (id, state, t) =>
    set((s) => {
      const prev = s.devices[id];
      if (!prev) return {};
      return {
        devices: {
          ...s.devices,
          [id]: {
            ...prev, state, state_at: t, online: true,
            identify: Boolean((state as any)?.identify),
            remote: (state as any)?.remote ?? (state as any)?.plc?.remote ?? prev.remote,
          },
        },
        beats: { ...s.beats, [id]: performance.now() },
      };
    }),
  removeDevice: (id) =>
    set((s) => {
      const devices = { ...s.devices };
      delete devices[id];
      return { devices };
    }),
  setAlarms: (alarms, counts) => set({ alarms, counts }),
  pushEvents: (id, events) =>
    set((s) => ({ feed: [...events.map((e) => ({ ...e, device_id: id })).reverse(), ...s.feed].slice(0, 150) })),
  seedFeed: (events) => set((s) => (s.feed.length ? {} : { feed: events })),
  pushAudit: (e) =>
    set((s) => {
      const i = s.audit.findIndex((a) => a.id === e.id);
      if (i >= 0) {
        const audit = s.audit.slice();
        audit[i] = e;
        return { audit };
      }
      return { audit: [e, ...s.audit].slice(0, 80) };
    }),
  setAdoption: (adoption) => set({ adoption }),
}));

export const isAdmin = (u: User | null) => u?.role === "admin";
export const canOperate = (u: User | null) => u?.role === "admin" || u?.role === "operator";

/** adopted devices in display order */
export function sortedDevices(devices: Record<string, Device>, status: Device["status"] = "adopted"): Device[] {
  return Object.values(devices)
    .filter((d) => d.status === status)
    .sort((a, b) => a.sort - b.sort || a.created_at - b.created_at);
}

export function useDevice(id: string | undefined) {
  return useStore((s) => (id ? s.devices[id] : undefined));
}

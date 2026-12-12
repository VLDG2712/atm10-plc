/* The backend, in the browser, for the demo build only (npm run build:demo).

   It answers the same REST paths with the same JSON shapes as webapp/backend and pushes the same
   live messages, so every page runs unchanged: device adoption, commands with acknowledgements and an
   audit trail, an ISA-18.2 alarm engine (a port of backend/app/alarms.py), tiered history, event logs,
   users and settings. The plant itself is in sim.ts. Nothing leaves the browser and nothing is saved. */
import {
  MATRIX_SCHEMA, Plant, SEEDS, T0, T_BRINE_OFF, T_OUTAGE, T_OUTAGE_END, clamp, synthFusion, synthGame, synthMachineEvents,
  synthNightEvents, synthPulses, synthRunning, synthTank, type Who,
} from "./sim";

type Json = any;
type Dict = Record<string, any>;

class HttpError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

const now = () => Date.now() / 1000;
const clone = <T>(x: T): T => (x === undefined ? x : JSON.parse(JSON.stringify(x)));
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const hex = (n: number) => Array.from(crypto.getRandomValues(new Uint8Array(Math.ceil(n / 2))), (b) => b.toString(16).padStart(2, "0")).join("").slice(0, n);
const b64 = (n: number) => Array.from(crypto.getRandomValues(new Uint8Array(n)), (b) => "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_"[b & 63]).join("");
const ROLE_RANK: Record<string, number> = { viewer: 0, operator: 1, admin: 2 };
const SEV_RANK: Record<string, number> = { info: 0, warning: 1, critical: 2 };
const OFFLINE_DELAY_S = 20;
const IP = "192.168.1.40";
const UA = navigator.userAgent.includes("Mobile") ? "Phone browser" : "This browser";

// ---------------------------------------------------------------------- paths and templates (util.py)
function getPath(obj: any, path: string): any {
  if (!path) return obj;
  let cur = obj;
  for (const part of path.split(".")) {
    if (cur == null || typeof cur !== "object") return undefined;
    cur = Array.isArray(cur) ? cur[Number(part)] : cur[part];
  }
  return cur;
}
const asList = (x: any): any[] => (Array.isArray(x) ? x : []);
function fmtValue(v: any, filt?: string): string {
  if (v === undefined || v === null) return "?";
  if (filt === "pct" && typeof v === "number") return `${(v * 100).toFixed(1)} %`;
  if (typeof v === "boolean") return v ? "yes" : "no";
  if (typeof v === "number" && !Number.isInteger(v)) return Math.abs(v) >= 1000 ? Math.round(v).toLocaleString("en") : String(Number(v.toPrecision(3)));
  return String(v);
}
function render(tpl: string, ctx: any, root?: any): string {
  return String(tpl).replace(/\{([A-Za-z0-9_.]+)(?:\|([a-z]+))?\}/g, (_m, p: string, f?: string) => {
    let v = getPath(ctx, p);
    if (v === undefined && root !== undefined) v = getPath(root, p);
    return fmtValue(v, f);
  }).slice(0, 300);
}

// ---------------------------------------------------------------------- records
interface Dev extends Dict {
  id: string; name: string; role: string; status: "adopted" | "pending" | "rejected"; schema: Dict; state: Dict | null;
  online: boolean; connected: boolean; who: Who;
}
interface Alarm {
  key: string; device_id: string | null; rule: string; sev: string; text: string; active: boolean; raised_at: number;
  acked: boolean; acked_by: string | null; acked_at: number | null; cleared_at: number | null; shelved_until: number | null; shelved_by: string | null; count: number;
}
interface Series { id: number; device_id: string; key: string; removed?: boolean }

const ID: Record<Who, string> = { chem: "dev_4b1e9c27", fusion: "dev_9d03a5f1", celestial: "dev_e27c8b40", matrix: "dev_5a6f12d9" };
const SHA_OLD = "6f3a9c1d2e8b47a05c9e1f0b3d7a6c4e8f21b9d0";
const SHA_NEW = "a41c7e09b5d2f86e3c1a9b7d0e5f24c6b8d3a17e";

class DemoServer {
  plant: Plant;
  listener: ((m: Json) => void) | null = null;
  me: Dict | null = null;
  users: Dict[];
  devices: Dev[] = [];
  alarms = new Map<string, Alarm>();
  since = new Map<string, number>();
  overrides: Record<string, { rule_key: string; disabled: number; sev: string | null }> = {};
  custom: Dict[] = [];
  alarmLog: Dict[] = [];
  events: Dict[] = []; // newest first
  audit: Dict[] = []; // newest first
  series: Series[] = [];
  rec = new Map<number, Map<number, number>>();
  adoption = { mode: "open", until: null as number | null };
  joinKey = `atj_${b64(43)}`;
  notify = { ntfy_server: "https://ntfy.sh", ntfy_topic: "atm10-plant-7f3k", ntfy_token: "", ntfy_min_sev: "warning", push_enabled: true };
  sessions: Dict[] = [];
  private ids = { audit: 300, alarmLog: 80, user: 3, series: 0 };
  private matrixAt = 0; // when the induction matrix (next) asks to join
  private identifyUntil: Record<string, number> = {};
  private down: Record<string, { until: number; then: () => void }> = {};
  private lastRec = 0;
  private dirty = false;

  constructor() {
    const t = now();
    this.users = [
      { id: 1, username: "demo", display: "Demo admin", role: "admin", disabled: false, created_at: t - 9 * 86400, last_login_at: t - 3600 * 20, prefs: {} },
      { id: 2, username: "ops", display: "Night shift", role: "operator", disabled: false, created_at: t - 6 * 86400, last_login_at: t - 2600, prefs: {} },
      { id: 3, username: "guest", display: "Friends (read only)", role: "viewer", disabled: false, created_at: t - 4 * 86400, last_login_at: t - 86400 * 2, prefs: {} },
    ];
    this.plant = new Plant((who, text) => this.logLine(ID[who], text));
    for (const who of ["chem", "fusion", "celestial"] as Who[]) this.devices.push(this.makeDevice(who));
    for (const d of this.devices) this.ensureSeries(d);
    this.backlog();
    window.setInterval(() => this.tick(), 1000);
  }

  // ==================================================================== devices
  private makeDevice(who: Who): Dev {
    const t = now();
    const role = { chem: "chem-plc", fusion: "fusion-plc", celestial: "celestial", matrix: "power-matrix" }[who];
    const name = { chem: "Chemical plant", fusion: "Fusion reactor", celestial: "Celestial station", matrix: "Induction matrix" }[who];
    const seed = SEEDS[role];
    const created = t - (who === "matrix" ? 0 : 9 * 86400 - ["chem", "fusion", "celestial"].indexOf(who) * 4);
    const sha = who === "fusion" ? SHA_OLD : SHA_NEW;
    const d: Dev = {
      id: ID[who], who, name, role, status: who === "matrix" ? "pending" : "adopted",
      token_hint: who === "matrix" ? null : `atd_…${b64(4)}`, iid: hex(8), replaces: null,
      cid: seed?.cid ?? 23, label: seed?.label ?? "MATRIX", proto: 2,
      fw: { role, lib: "2.0.0", ref: "main", sha, installed: Math.round((t - (who === "fusion" ? 12 : 2) * 86400) * 1000) },
      caps: who === "matrix" ? ["identify", "reboot", "remote"] : ["identify", "reboot", "update", "remote"],
      color: null, icon: null, notes: who === "fusion" ? "Hohlraum spares are in the chest behind the controller." : "", sort: 0, legacy: false,
      offline_alarm: true, created_at: created, adopted_at: who === "matrix" ? null : created + 31, last_seen: t, last_ip: IP,
      online: who !== "matrix", connected: true, connected_at: t - 2840, remote: true, identify: false,
      update: who === "matrix" ? null : { ref: "main", latest: SHA_NEW, behind: who === "fusion" ? 2 : 0 },
      state_at: null, schema: who === "matrix" ? clone(MATRIX_SCHEMA) : clone(seed.schema), state: null,
    };
    d.state = this.exportOf(d);
    return d;
  }

  private exportOf(d: Dev): Dict {
    const st = d.who === "chem" ? this.plant.exportChem() : d.who === "fusion" ? this.plant.exportFusion() : d.who === "celestial" ? this.plant.exportCelestial() : this.plant.exportMatrix();
    if ((this.identifyUntil[d.id] ?? 0) > now()) (st as Dict).identify = true;
    return st;
  }

  private summary(d: Dev, withState = true): Dict {
    const { who: _who, state, ...rest } = d;
    void _who;
    const out: Dict = clone(rest);
    if (this.me?.role !== "admin") out.last_ip = null;
    if (withState) out.state = clone(state);
    return out;
  }

  private dev(id: string, adoptedOnly = false): Dev {
    const d = this.devices.find((x) => x.id === id);
    if (!d || (adoptedOnly && d.status !== "adopted")) throw new HttpError(404, "No such device.");
    return d;
  }

  private publish(d: Dev) {
    if (d.status !== "adopted" && this.me?.role !== "admin") return;
    this.emit({ type: "device", device: this.summary(d, false) });
  }

  private ensureSeries(d: Dev) {
    for (const key of Object.keys(d.schema?.metrics ?? {})) {
      if (!this.series.some((s) => s.device_id === d.id && s.key === key)) this.series.push({ id: ++this.ids.series, device_id: d.id, key });
    }
  }

  // ==================================================================== live loop
  private tick() {
    const t = now();
    this.plant.step(t);
    for (const [id, dn] of Object.entries(this.down)) {
      if (t >= dn.until) {
        delete this.down[id];
        dn.then();
      }
    }
    const record = Math.floor(t / 5) * 5;
    const doRecord = record > this.lastRec;
    if (doRecord) this.lastRec = record;
    for (const d of this.devices) {
      if (d.status !== "adopted") continue;
      if (d.online) {
        const prevIdentify = d.identify;
        d.state = this.exportOf(d);
        d.state_at = d.last_seen = t;
        d.identify = !!d.state.identify;
        if (prevIdentify !== d.identify) this.publish(d);
        this.emit({ type: "state", id: d.id, state: clone(d.state), t });
        this.evaluate(d, t);
        if (doRecord) this.record(d, record);
      }
      this.deviceStatus(d, t);
    }
    if (this.adoption.mode === "timed" && this.adoption.until && t > this.adoption.until) {
      this.adoption = { mode: "closed", until: null };
      this.emit({ type: "adoption", adoption: this.adoptionView() });
    }
    if (this.matrixAt && t >= this.matrixAt) this.matrixJoins(t);
    for (const a of this.alarms.values()) {
      if (a.shelved_until && a.shelved_until <= t) {
        a.shelved_until = a.shelved_by = null;
        this.alog(a, "shelve expired");
        this.dirty = true;
      }
    }
    this.flushAlarms();
  }

  emit(m: Json) {
    if (this.me && this.listener) this.listener(m);
  }

  private logLine(deviceId: string, text: string, ts = now()) {
    const e = { device_id: deviceId, ts, text };
    this.events.unshift(e);
    if (this.events.length > 4000) this.events.length = 4000;
    this.emit({ type: "events", id: deviceId, events: [e] });
  }

  private matrixJoins(t: number) {
    this.matrixAt = 0;
    if (!this.adoptionOpen()) {
      this.matrixAt = t + 30; // the computer retries
      return;
    }
    if (this.devices.some((d) => d.who === "matrix")) return;
    const d = this.makeDevice("matrix");
    d.online = false;
    d.created_at = t;
    this.devices.push(d);
    this.addAudit("device", "computer asked to join", { device: d, ip: IP });
    this.publish(d);
  }

  // ==================================================================== history
  private record(d: Dev, t: number) {
    const metrics = d.state?.metrics ?? {};
    for (const s of this.series) {
      if (s.device_id !== d.id || s.removed) continue;
      const v = metrics[s.key];
      if (typeof v !== "number" || !Number.isFinite(v)) continue;
      let m = this.rec.get(s.id);
      if (!m) this.rec.set(s.id, (m = new Map()));
      m.set(t, v);
    }
  }

  /** Before the demo started: made-up but repeatable; after: what the simulation recorded. */
  private synth(s: Series, t: number): number | null {
    const d = this.devices.find((x) => x.id === s.device_id);
    if (!d || t >= T0 || d.who === "matrix") return null;
    if (d.who === "chem") {
      if (s.key.startsWith("tank.")) return synthTank(s.key.slice(5), t);
      if (s.key.startsWith("run.")) {
        const i = SEEDS["chem-plc"].state.machines.findIndex((m: Dict) => `run.${m.name.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "")}` === s.key);
        return i >= 0 ? (synthRunning(i, t) ? 1 : 0) : null;
      }
      if (s.key === "plc.scan_ms") return 0.25 + 0.3 * Math.abs(Math.sin(t * 0.37)) + (Math.sin(t * 0.0113) > 0.995 ? 3 : 0);
      return null;
    }
    if (d.who === "fusion") return synthFusion(s.key, t);
    if (s.key === "time") return synthGame(t);
    if (s.key === "pulses") return synthPulses(t);
    return null;
  }

  private value(s: Series, t: number): number | null {
    return t < T0 ? this.synth(s, t) : this.rec.get(s.id)?.get(t) ?? null;
  }

  private history(ids: number[], t0: number, t1: number, points: number) {
    const span = Math.max(1, t1 - t0);
    const tnow = now();
    let tier: "raw" | "1m" | "1h" = "1h";
    let step = 3600;
    if (span / 5 <= points * 1.25 && t0 >= tnow - 48 * 3600) [tier, step] = ["raw", 5];
    else if (span / 60 <= points * 1.25 && t0 >= tnow - 30 * 86400) [tier, step] = ["1m", 60];
    const sel = ids.map((id) => this.series.find((s) => s.id === id)).filter(Boolean) as Series[];
    const lo = Math.floor(t0 / step) * step;
    const hi = Math.min(Math.floor(t1), Math.floor(tnow));
    const t: number[] = [];
    const out: Dict = {};
    for (const s of sel) out[String(s.id)] = tier === "raw" ? { v: [] } : { v: [], min: [], max: [] };
    for (let b = lo; b <= hi; b += step) {
      const row = sel.map((s) => (tier === "raw" ? this.rawPoint(s, b) : this.bucket(s, b, step)));
      if (row.every((r) => r === null)) continue;
      t.push(b);
      sel.forEach((s, i) => {
        const r = row[i];
        const o = out[String(s.id)];
        if (tier === "raw") o.v.push(r as number | null);
        else {
          const [avg, mn, mx] = (r as [number, number, number] | null) ?? [null, null, null];
          o.v.push(avg);
          o.min.push(mn);
          o.max.push(mx);
        }
      });
    }
    return { tier, step, t, series: out };
  }

  private rawPoint(s: Series, t: number): number | null {
    return this.value(s, t);
  }

  private bucket(s: Series, b: number, step: number): [number, number, number] | null {
    const vals: number[] = [];
    if (b < T0) {
      const k = step === 60 ? 12 : 24;
      for (let i = 0; i < k; i++) {
        const t = b + (i + 0.5) * (step / k);
        if (t >= T0) break;
        const v = this.synth(s, Math.round(t));
        if (v !== null) vals.push(v);
      }
    }
    const m = this.rec.get(s.id);
    if (m && b + step > T0) for (const [t, v] of m) if (t >= b && t < b + step) vals.push(v);
    if (!vals.length) return null;
    return [vals.reduce((a, x) => a + x, 0) / vals.length, Math.min(...vals), Math.max(...vals)];
  }

  private seriesList() {
    return this.series.map((s) => {
      const d = this.devices.find((x) => x.id === s.device_id);
      const meta = d?.schema?.metrics?.[s.key] ?? {};
      return { id: s.id, device_id: s.device_id, key: s.key, device_name: d ? d.name : "(removed device)", removed: !d, ...meta };
    }).filter((s) => {
      const d = this.devices.find((x) => x.id === s.device_id);
      return !d || d.status === "adopted";
    });
  }

  // ==================================================================== alarms (alarms.py)
  private condition(op: string, v: any, target: any, hyst: number, active: boolean): boolean {
    const truthy = v !== undefined && v !== null && v !== false;
    if (op === "truthy") return truthy;
    if (op === "falsy") return !truthy;
    if (op === "eq") return v === target;
    if (op === "ne") return v !== undefined && v !== null && v !== target;
    if (op === "in") return Array.isArray(target) && target.includes(v);
    if (typeof v !== "number" || typeof target !== "number") return false;
    const h = active ? hyst : 0;
    if (op === "lt") return v < target + h;
    if (op === "le") return v <= target + h;
    if (op === "gt") return v > target - h;
    if (op === "ge") return v >= target - h;
    return false;
  }

  private evaluate(d: Dev, t: number) {
    const state = d.state ?? {};
    const seen = new Set<string>();
    for (const rule of asList(d.schema?.alarms)) {
      const ov = this.overrides[`${d.id}:${rule.id}`];
      if (ov?.disabled) continue;
      const sev = ov?.sev || rule.sev;
      if (rule.each) {
        asList(getPath(state, rule.each)).forEach((el, i) => {
          if (!el || typeof el !== "object") return;
          const name = rule.key ? el[rule.key] : i;
          const key = `${d.id}|${rule.id}|${name}`;
          seen.add(key);
          this.step(key, d.id, rule.id, sev, rule, getPath(el, rule.path), render(rule.text, el, state), t);
        });
      } else {
        const key = `${d.id}|${rule.id}`;
        seen.add(key);
        this.step(key, d.id, rule.id, sev, rule, getPath(state, rule.path), render(rule.text, state), t);
      }
    }
    for (const rule of this.custom) {
      if (rule.device_id !== d.id || !rule.enabled) continue;
      const key = `${d.id}|custom${rule.id}`;
      seen.add(key);
      const v = state.metrics?.[rule.metric];
      if (typeof v !== "number") continue;
      this.step(key, d.id, `custom${rule.id}`, rule.sev, rule, v, rule.text.replace("{value}", String(Number(v.toPrecision(4)))), t);
    }
    for (const [key, a] of this.alarms) if (a.device_id === d.id && a.active && !seen.has(key) && a.rule !== "offline") this.clear(key, a, t);
  }

  private deviceStatus(d: Dev, t: number) {
    const key = `${d.id}|offline`;
    if (!d.offline_alarm) {
      const a = this.alarms.get(key);
      if (a?.active) this.clear(key, a, t);
      this.since.delete(key);
      return;
    }
    this.step(key, d.id, "offline", "warning", { op: "truthy", delay: OFFLINE_DELAY_S }, !d.online, `${d.name} is offline`, t);
  }

  private step(key: string, deviceId: string, ruleId: string, sev: string, rule: Dict, value: any, text: string, t: number) {
    let a = this.alarms.get(key);
    const active = !!a?.active;
    const cond = this.condition(rule.op ?? "truthy", value, rule.value, Number(rule.hyst ?? 0), active);
    if (cond) {
      if (active && a) {
        if (a.text !== text || a.sev !== sev) [a.text, a.sev, this.dirty] = [text, sev, true];
        return;
      }
      if (!this.since.has(key)) this.since.set(key, t);
      if (t - (this.since.get(key) ?? t) < Number(rule.delay ?? 0)) return;
      if (!a) {
        a = { key, device_id: deviceId, rule: ruleId, sev, text, active: true, raised_at: t, acked: false, acked_by: null, acked_at: null, cleared_at: null, shelved_until: null, shelved_by: null, count: 1 };
        this.alarms.set(key, a);
      } else Object.assign(a, { active: true, acked: false, acked_by: null, acked_at: null, raised_at: t, cleared_at: null, sev, text, count: a.count + 1 });
      this.alog(a, "raised");
      this.dirty = true;
    } else {
      this.since.delete(key);
      if (active && a) this.clear(key, a, t);
    }
  }

  private clear(key: string, a: Alarm, t: number) {
    a.active = false;
    a.cleared_at = t;
    this.since.delete(key);
    this.alog(a, "cleared");
    if (a.acked) this.alarms.delete(key);
    this.dirty = true;
  }

  private alog(a: Alarm, event: string, user: string | null = null, ts = now()) {
    this.alarmLog.unshift({ id: ++this.ids.alarmLog, ts, key: a.key, device_id: a.device_id, sev: a.sev, event, text: a.text, user });
  }

  private listing() {
    const t = now();
    return [...this.alarms.values()]
      .map((a) => ({ ...a, device_name: this.devName(a.device_id), shelved: !!(a.shelved_until && a.shelved_until > t) }))
      .sort((x, y) => Number(!x.active || x.shelved) - Number(!y.active || y.shelved) || Number(x.acked) - Number(y.acked) || SEV_RANK[y.sev] - SEV_RANK[x.sev] || y.raised_at - x.raised_at);
  }

  private counts() {
    const t = now();
    const c: Dict = { critical: 0, warning: 0, info: 0, unacked: 0, shelved: 0 };
    for (const a of this.alarms.values()) {
      if (a.shelved_until && a.shelved_until > t) {
        c.shelved++;
        continue;
      }
      if (a.active) c[a.sev]++;
      if (!a.acked) c.unacked++;
    }
    return c;
  }

  private flushAlarms() {
    if (!this.dirty) return;
    this.dirty = false;
    this.emit({ type: "alarms", alarms: this.listing(), counts: this.counts() });
  }

  private devName(id: string | null) {
    return this.devices.find((d) => d.id === id)?.name ?? id ?? "server";
  }

  // ==================================================================== audit
  private addAudit(kind: string, action: string, o: { user?: Dict | null; device?: Dev; detail?: any; ok?: boolean | null; result?: string | null; ip?: string | null; ts?: number } = {}) {
    const e = {
      id: ++this.ids.audit, ts: o.ts ?? now(), kind, action, user_id: o.user?.id ?? null, username: o.user?.username ?? null,
      ip: o.ip === undefined ? (o.user ? IP : null) : o.ip, device_id: o.device?.id ?? null, device_name: o.device?.name ?? null,
      detail: o.detail === undefined ? null : JSON.stringify(o.detail), ok: o.ok === undefined || o.ok === null ? null : Number(o.ok), result: o.result ?? null,
    };
    this.audit.unshift(e);
    if (o.ts === undefined) this.emit({ type: "audit", entry: this.redact(e) });
    return e;
  }

  private finishAudit(e: Dict, ok: boolean, result: string) {
    e.ok = Number(ok);
    e.result = result;
    this.emit({ type: "audit", entry: this.redact(e) });
  }

  private redact(e: Dict) {
    const c = clone(e);
    if (this.me?.role !== "admin") {
      c.ip = null;
      if (c.kind === "login") c.detail = null;
    }
    return c;
  }

  // ==================================================================== a lived-in past
  private backlog() {
    const t = now();
    const chem = ID.chem;
    // PLC log lines of the last 45 minutes, from the same model as the history
    const from = t - 45 * 60;
    for (const e of synthMachineEvents(from, Math.floor(t))) this.events.push({ device_id: chem, ts: e.t, text: e.text });
    for (const e of synthNightEvents(from, t)) this.events.push({ device_id: ID[e.who], ts: e.t, text: e.text });
    this.events.push({ device_id: chem, ts: T_BRINE_OFF, text: "Separator brine: mode AUTO -> OFF (web ops)" });
    const boot = t - 47 * 60;
    this.events.push(
      { device_id: chem, ts: boot, text: "CHEM PLC started" }, { device_id: chem, ts: boot + 1, text: "web: online as 'Chemical plant'" },
      { device_id: ID.fusion, ts: boot + 2, text: "web: online as 'Fusion reactor'" }, { device_id: ID.celestial, ts: boot + 2, text: "web: online as 'Celestial station'" },
    );
    this.events.sort((a, b) => b.ts - a.ts);

    // the audit trail
    const [demo, ops] = this.users;
    const chemDev = this.devices[0];
    const fusion = this.devices[1];
    const cel = this.devices[2];
    const past = (kind: string, action: string, ts: number, o: Dict = {}) => this.addAudit(kind, action, { ...o, ts });
    past("device", "adopted", chemDev.adopted_at, { user: demo, device: chemDev });
    past("device", "adopted", fusion.adopted_at, { user: demo, device: fusion });
    past("device", "adopted", cel.adopted_at, { user: demo, device: cel });
    past("user", "added user ops (operator)", t - 6 * 86400, { user: demo, ok: true });
    past("user", "added user guest (viewer)", t - 4 * 86400, { user: demo, ok: true });
    past("settings", "notification settings changed", t - 4 * 86400 + 300, { user: demo, ok: true });
    past("cmd", "Stop", T_OUTAGE - 4, { user: ops, device: fusion, detail: { cmd: "stop", args: {} }, ok: true, result: "stop requested" });
    past("cmd", "Start", T_OUTAGE_END - 20, { user: ops, device: fusion, detail: { cmd: "start", args: {} }, ok: true, result: "start requested" });
    past("login", "logged in", t - 3600 * 20, { user: demo, ok: true });
    past("cmd", "Start/stop levels", t - 3600 * 19.6, { user: demo, device: chemDev, detail: { cmd: "set_limits", args: { machine: 2, low: 0.25, high: 0.85 } }, ok: true, result: "Separator brine: start below 25%, stop above 85%" });
    past("login", "logged in", t - 2600, { user: ops, ok: true });
    past("alarm", "acknowledged 1 alarm", t - 2400, { user: ops, ok: true });
    past("cmd", "Machine mode", T_BRINE_OFF - 1, { user: ops, device: chemDev, detail: { cmd: "set_mode", args: { machine: 2, mode: "OFF" } }, ok: true, result: "Separator brine: AUTO -> OFF" });
    this.audit.sort((a, b) => b.ts - a.ts);

    // alarm history, and one alarm that cleared but nobody acknowledged yet
    const old = (key: string, dev: string, sev: string, text: string, raised: number, cleared: number, ackBy: string | null, ackAt?: number) => {
      const a = { key, device_id: dev, sev, text } as Alarm;
      this.alog(a, "raised", null, raised);
      this.alog(a, "cleared", null, cleared);
      if (ackBy) this.alog(a, "acknowledged", ackBy, ackAt ?? cleared + 60);
    };
    old(`${ID.chem}|link`, ID.chem, "warning", "Link to the fusion PLC lost", T_OUTAGE - 2, T_OUTAGE + 3, "ops", T_OUTAGE + 40);
    old(`${ID.chem}|high|D2`, ID.chem, "warning", "Deuterium is almost full", t - 5 * 3600, t - 5 * 3600 + 140, "demo", t - 4.9 * 3600);
    old(`${ID.fusion}|fuel_low|T2`, ID.fusion, "warning", "Tritium fuel low - running at minimum rate", t - 2650, t - 2480, "ops", t - 2400);
    const o2 = `${ID.chem}|high|O2`;
    const a: Alarm = { key: o2, device_id: ID.chem, rule: "high", sev: "warning", text: "Oxygen is almost full", active: false, raised_at: t - 380, acked: false, acked_by: null, acked_at: null, cleared_at: t - 236, shelved_until: null, shelved_by: null, count: 1 };
    this.alarms.set(o2, a);
    this.alog(a, "raised", null, t - 380);
    this.alog(a, "cleared", null, t - 236);
    this.alarmLog.sort((x, y) => y.ts - x.ts);
  }

  // ==================================================================== auth helpers
  private user(min: "viewer" | "operator" | "admin" = "viewer"): Dict {
    if (!this.me) throw new HttpError(401, "Log in first.");
    if (ROLE_RANK[this.me.role] < ROLE_RANK[min]) throw new HttpError(403, `This needs the ${min} role.`);
    return this.me;
  }

  private snapshot() {
    const admin = this.me?.role === "admin";
    return {
      type: "snapshot", me: clone(this.me), time: now(),
      devices: this.devices.filter((d) => admin || d.status === "adopted").map((d) => this.summary(d)),
      alarms: this.listing(), counts: this.counts(), adoption: admin ? this.adoptionView() : null,
    };
  }

  private serverInfo() {
    return { version: "2.0.0", protocol: 2, ws_url: "wss://plc.example.net/ws/plc", update_refs: ["main"], repo: "VLDG2712/atm10-plc", push_key: null, offline_s: 10, time: now() };
  }

  private adoptionOpen() {
    return this.adoption.mode === "open" || (this.adoption.mode === "timed" && (this.adoption.until ?? 0) > now());
  }

  private adoptionView() {
    return { ...this.adoption, open: this.adoptionOpen(), join_key: this.joinKey };
  }

  connect(f: (m: Json) => void) {
    this.listener = f;
    if (this.me) f(this.snapshot());
  }

  disconnect() {
    this.listener = null;
  }

  // ==================================================================== REST
  async api(path: string, method: string, body: any): Promise<unknown> {
    const url = new URL(path, "https://demo.invalid");
    const q = url.searchParams;
    const p = url.pathname.replace(/^\/api/, "");
    const parts = p.split("/").filter(Boolean);
    await wait(method === "GET" ? 40 + Math.random() * 80 : 120 + Math.random() * 160);
    const res = await this.route(method, parts, q, body ?? {});
    return clone(res);
  }

  private async route(method: string, parts: string[], q: URLSearchParams, b: Dict): Promise<unknown> {
    const [a0, a1, a2] = parts;
    const M = method;
    // ---------------------------------------------------------------- auth
    if (a0 === "auth" && a1 === "login" && M === "POST") {
      const u = this.users.find((x) => x.username === String(b.username ?? "").trim());
      if (!u || u.disabled || !b.password) {
        this.addAudit("login", "login failed", { ip: IP, detail: { username: String(b.username ?? "").slice(0, 64) }, ok: false });
        throw new HttpError(401, "Wrong username or password.");
      }
      u.last_login_at = now();
      this.me = u;
      this.sessions = [{ id: hex(12), current: true, created_at: now(), last_seen_at: now(), expires_at: now() + 12 * 3600, ip: IP, ua: UA }];
      this.addAudit("login", "logged in", { user: u, ok: true });
      if (!this.devices.some((d) => d.who === "matrix") && !this.matrixAt) this.matrixAt = now() + 22;
      return { user: u };
    }
    if (a0 === "auth" && a1 === "logout") {
      this.me = null;
      this.listener = null;
      return { ok: true };
    }
    if (a0 === "me" && !a1 && M === "GET") return { user: this.user(), server: this.serverInfo() };
    if (a0 === "me" && a1 === "prefs") {
      this.user().prefs = b.prefs ?? {};
      return { ok: true };
    }
    if (a0 === "me" && a1 === "password") {
      const u = this.user();
      const problem = passwordProblem(String(b.new ?? ""));
      if (!b.current) throw new HttpError(400, "The current password is wrong.");
      if (problem) throw new HttpError(400, problem);
      this.addAudit("user", "changed own password", { user: u, ok: true });
      return { ok: true };
    }
    if (a0 === "me" && a1 === "sessions") {
      this.user();
      if (M === "DELETE") {
        this.sessions = this.sessions.filter((s) => s.id !== a2);
        return { ok: true, ended: 1 };
      }
      return this.sessions;
    }

    // ---------------------------------------------------------------- users
    if (a0 === "users") {
      const admin = this.user("admin");
      if (M === "GET") return [...this.users].sort((x, y) => x.username.localeCompare(y.username));
      if (M === "POST") {
        const name = String(b.username ?? "").trim();
        if (!/^[A-Za-z0-9_.-]{2,32}$/.test(name)) throw new HttpError(422, "Usernames are 2 to 32 letters, digits, dots, dashes or underscores.");
        const problem = passwordProblem(String(b.password ?? ""));
        if (problem) throw new HttpError(400, problem);
        if (this.users.some((u) => u.username === name)) throw new HttpError(409, "That username is taken.");
        const u = { id: ++this.ids.user, username: name, display: String(b.display ?? ""), role: b.role, disabled: false, created_at: now(), last_login_at: null, prefs: {} };
        this.users.push(u);
        this.addAudit("user", `added user ${u.username} (${u.role})`, { user: admin, ok: true });
        return u;
      }
      const u = this.users.find((x) => x.id === Number(a1));
      if (!u) throw new HttpError(404, "No such user.");
      const admins = this.users.filter((x) => x.role === "admin" && !x.disabled).length;
      if (M === "PATCH") {
        const losing = u.role === "admin" && !u.disabled && ((b.role && b.role !== "admin") || b.disabled === true);
        if (losing && admins <= 1) throw new HttpError(400, "Keep at least one active admin.");
        if (b.password) {
          const problem = passwordProblem(String(b.password));
          if (problem) throw new HttpError(400, problem);
        }
        const what = ["role", "disabled", "display", "password"].filter((k) => b[k] !== undefined && b[k] !== null && b[k] !== "");
        for (const k of ["role", "disabled", "display"]) if (b[k] !== undefined && b[k] !== null) u[k] = b[k];
        this.addAudit("user", `changed user ${u.username}: ${what.join(", ")}`, { user: admin, ok: true });
        return u;
      }
      if (M === "DELETE") {
        if (u.id === admin.id) throw new HttpError(400, "You can't delete your own account.");
        if (u.role === "admin" && !u.disabled && admins <= 1) throw new HttpError(400, "Keep at least one active admin.");
        this.users = this.users.filter((x) => x !== u);
        this.addAudit("user", `deleted user ${u.username}`, { user: admin, ok: true });
        return { ok: true };
      }
    }

    // ---------------------------------------------------------------- devices
    if (a0 === "devices") {
      if (!a1 && M === "GET") {
        const admin = this.user().role === "admin";
        return this.devices.filter((d) => admin || d.status === "adopted").sort((x, y) => Number(x.status !== "adopted") - Number(y.status !== "adopted") || x.sort - y.sort || x.created_at - y.created_at).map((d) => this.summary(d));
      }
      if (!a1 && M === "POST") return this.addDevice(this.user("admin"), b);
      const d = this.dev(a1);
      if (!a2) {
        if (M === "GET") {
          if (d.status !== "adopted" && this.user().role !== "admin") throw new HttpError(404, "No such device.");
          return this.summary(d);
        }
        if (M === "PATCH") return this.editDevice(this.user("admin"), d, b);
        if (M === "DELETE") return this.removeDevice(this.user("admin"), d, q.get("purge") === "1" || q.get("purge") === "true");
      }
      if (a2 === "adopt") return this.adopt(this.user("admin"), d, b);
      if (a2 === "reject") {
        const admin = this.user("admin");
        if (d.status !== "pending") throw new HttpError(404, "That join request is gone.");
        Object.assign(d, { status: "rejected", connected: false, last_seen: now() }); // it stays rejected until an admin deletes that
        this.addAudit("device", "rejected", { user: admin, device: d });
        this.publish(d);
        return { ok: true };
      }
      if (a2 === "token") {
        const admin = this.user("admin");
        const token = `atd_${b64(43)}`;
        d.token_hint = `atd_…${token.slice(-4)}`;
        this.addAudit("device", "token replaced", { user: admin, device: d, detail: { delivered: d.online } });
        this.publish(d);
        return { token, delivered: d.online, ws_url: this.serverInfo().ws_url };
      }
      if (a2 === "command") return this.command(this.user("operator"), d, b);
      if (a2 === "events") {
        this.user();
        return this.eventList(d.id, q);
      }
    }
    if (a0 === "events") {
      this.user();
      return this.eventList(null, q);
    }
    if (a0 === "adoption") {
      const admin = this.user("admin");
      if (M === "POST" && a1 === "rotate") {
        this.joinKey = `atj_${b64(43)}`;
        this.addAudit("settings", "join key replaced", { user: admin, ok: true });
        this.emit({ type: "adoption", adoption: this.adoptionView() });
        return this.adoptionView();
      }
      if (M === "POST") {
        this.adoption = { mode: b.mode, until: b.mode === "timed" ? now() + Number(b.minutes ?? 15) * 60 : null };
        this.addAudit("settings", `adoption ${b.mode}${b.minutes ? ` for ${b.minutes} min` : ""}`, { user: admin, ok: true });
        this.emit({ type: "adoption", adoption: this.adoptionView() });
        return this.adoptionView();
      }
      return this.adoptionView();
    }

    // ---------------------------------------------------------------- alarms
    if (a0 === "alarms") {
      if (!a1) {
        this.user();
        return { alarms: this.listing(), counts: this.counts() };
      }
      if (a1 === "history") {
        this.user();
        const before = Number(q.get("before") ?? 0);
        const limit = Math.min(500, Number(q.get("limit") ?? 100));
        const dev = q.get("device");
        return this.alarmLog.filter((r) => (!before || r.ts < before) && (!dev || r.device_id === dev)).slice(0, limit).map((r) => ({ ...r, device_name: this.devName(r.device_id) }));
      }
      if (a1 === "ack") {
        const u = this.user("operator");
        let n = 0;
        const keys: string[] = b.all ? [...this.alarms.keys()] : asList(b.keys);
        for (const key of keys) {
          const a = this.alarms.get(key);
          if (!a || a.acked) continue;
          Object.assign(a, { acked: true, acked_by: u.username, acked_at: now() });
          this.alog(a, "acknowledged", u.username);
          if (!a.active) this.alarms.delete(key);
          n++;
        }
        if (n) {
          this.dirty = true;
          this.addAudit("alarm", `acknowledged ${n} alarm${n === 1 ? "" : "s"}`, { user: u, ok: true });
          this.flushAlarms();
        }
        return { acked: n };
      }
      if (a1 === "shelve") {
        const u = this.user("operator");
        const a = this.alarms.get(b.key);
        if (!a) throw new HttpError(404, "That alarm is gone.");
        if (b.minutes) {
          [a.shelved_until, a.shelved_by] = [now() + b.minutes * 60, u.username];
          this.alog(a, `shelved ${b.minutes} min`, u.username);
        } else {
          [a.shelved_until, a.shelved_by] = [null, null];
          this.alog(a, "unshelved", u.username);
        }
        this.addAudit("alarm", `${b.minutes ? `shelved for ${b.minutes} min: ` : "unshelved: "}${a.text}`, { user: u, ok: true });
        this.dirty = true;
        this.flushAlarms();
        return { ok: true };
      }
    }
    if (a0 === "alarm-rules") {
      if (M === "GET") {
        this.user();
        return {
          defs: this.devices.filter((d) => d.status === "adopted").map((d) => ({
            device_id: d.id, device_name: d.name, offline_alarm: d.offline_alarm,
            rules: asList(d.schema?.alarms).map((r) => {
              const ov = this.overrides[`${d.id}:${r.id}`];
              return { ...r, rule_key: `${d.id}:${r.id}`, disabled: !!ov?.disabled, sev_override: ov?.sev ?? null };
            }),
          })),
          custom: this.custom,
        };
      }
      const admin = this.user("admin");
      if (M === "POST") {
        this.dev(b.device_id, true);
        const r = { id: this.custom.reduce((m, x) => Math.max(m, x.id), 0) + 1, device_id: b.device_id, metric: b.metric, op: b.op, value: Number(b.value), hyst: Number(b.hyst ?? 0), delay: Number(b.delay ?? 0), sev: b.sev ?? "warning", text: b.text, enabled: 1, created_at: now(), created_by: admin.username };
        this.custom.push(r);
        this.addAudit("settings", `alarm rule added: ${r.text}`, { user: admin, ok: true });
        return r;
      }
      const r = this.custom.find((x) => x.id === Number(a1));
      if (M === "PATCH") {
        if (!r) throw new HttpError(404, "No such rule.");
        for (const k of ["op", "value", "hyst", "delay", "sev", "text"]) if (b[k] !== undefined && b[k] !== null) r[k] = b[k];
        if (b.enabled !== undefined && b.enabled !== null) r.enabled = Number(b.enabled);
        this.addAudit("settings", `alarm rule changed: ${r.text}`, { user: admin, ok: true });
        return r;
      }
      if (M === "DELETE") {
        this.custom = this.custom.filter((x) => x.id !== Number(a1));
        for (const [key, a] of this.alarms) if (a.rule === `custom${a1}`) this.alarms.delete(key);
        this.dirty = true;
        this.addAudit("settings", `alarm rule ${a1} deleted`, { user: admin, ok: true });
        return { ok: true };
      }
    }
    if (a0 === "alarm-overrides" && M === "PUT") {
      const admin = this.user("admin");
      if (!b.disabled && !b.sev) delete this.overrides[b.rule_key];
      else this.overrides[b.rule_key] = { rule_key: b.rule_key, disabled: Number(!!b.disabled), sev: b.sev ?? null };
      this.addAudit("settings", `alarm ${b.rule_key}: ${b.disabled ? "disabled" : b.sev ? `severity ${b.sev}` : "default"}`, { user: admin, ok: true });
      return { ok: true };
    }

    // ---------------------------------------------------------------- history, audit
    if (a0 === "history" && a1 === "series") {
      this.user();
      return this.seriesList();
    }
    if (a0 === "history" && !a1) {
      this.user();
      const t1 = Number(q.get("to") ?? 0) || now();
      const t0 = Number(q.get("from") ?? 0) || t1 - 3600;
      if (t0 >= t1) throw new HttpError(400, "'from' must be before 'to'.");
      const ids = (q.get("ids") ?? "").split(",").map(Number).filter((x) => Number.isInteger(x) && x > 0).slice(0, 16);
      return this.history(ids, t0, t1, clamp(Number(q.get("points") ?? 1200), 50, 5000));
    }
    if (a0 === "audit") {
      this.user();
      const before = Number(q.get("before") ?? 0);
      const kind = q.get("kind");
      const dev = q.get("device");
      const limit = Math.min(500, Number(q.get("limit") ?? 100));
      return this.audit.filter((e) => (!before || e.ts < before) && (!kind || e.kind === kind) && (!dev || e.device_id === dev)).slice(0, limit).map((e) => this.redact(e));
    }

    // ---------------------------------------------------------------- notifications, push, system
    if (a0 === "notify" && !a1) {
      const admin = this.user("admin");
      if (M === "PUT") {
        if (b.ntfy_server && !/^https?:\/\//.test(b.ntfy_server)) throw new HttpError(400, "The ntfy server must start with https:// or http://");
        for (const k of Object.keys(this.notify)) if (b[k] !== undefined && b[k] !== null) (this.notify as Dict)[k] = b[k];
        this.addAudit("settings", "notification settings changed", { user: admin, ok: true });
      }
      return this.notify;
    }
    if (a0 === "notify" && a1 === "test") {
      this.user();
      return { ntfy: "not sent (demo)", push: "not sent (demo)" };
    }
    if (a0 === "push") {
      this.user();
      if (a1 === "status") return { subscribed: false, min_sev: null };
      throw new HttpError(400, "Notifications work in the real app, not in this demo.");
    }
    if (a0 === "system" && !a1) {
      this.user("admin");
      const raw = [...this.rec.values()].reduce((n, m) => n + m.size, 0);
      return {
        version: "2.0.0", protocol: 2, python: "3.13 (simulated)", started: T0, uptime: now() - T0, db_bytes: 61_400_000 + raw * 24,
        counts: { users: this.users.length, series: this.series.length, raw: 960_000 + raw, m1: 1_240_000, h1: 21_300, events: 18_000 + this.events.length, audit: this.audit.length },
        devices_online: this.devices.filter((d) => d.online).length, ui_clients: 1,
        updates: { enabled: true, repo: "VLDG2712/atm10-plc", refs: ["main"], latest: { main: { sha: SHA_NEW, checked: now() - 600 } }, checked: now() - 600, error: null },
        settings: { offline_s: 10, history_raw_s: 5, keep_raw_h: 48, keep_1m_d: 30, keep_1h_d: 730, legacy_token: false, public_url: "https://plc.example.net" },
      };
    }
    if (a0 === "system" && a1 === "check-updates") {
      this.user("admin");
      return { latest: { main: { sha: SHA_NEW, checked: now() } }, error: null };
    }
    throw new HttpError(404, "Not found.");
  }

  private eventList(deviceId: string | null, q: URLSearchParams) {
    const before = Number(q.get("before") ?? 0);
    const limit = Math.min(500, Number(q.get("limit") ?? 100));
    return this.events.filter((e) => (!deviceId || e.device_id === deviceId) && (!before || e.ts < before)).slice(0, limit);
  }

  // ==================================================================== device actions
  private addDevice(admin: Dict, b: Dict) {
    const name = String(b.name ?? "").trim();
    if (!name) throw new HttpError(422, "Give the device a name.");
    const t = now();
    const token = `atd_${b64(43)}`;
    const d: Dev = {
      id: `dev_${hex(8)}`, who: "matrix", name, role: String(b.role || "custom"), status: "adopted", token_hint: `atd_…${token.slice(-4)}`,
      iid: null, replaces: null, cid: null, label: null, proto: 2, fw: {}, caps: [], color: null, icon: null, notes: String(b.notes ?? ""),
      sort: 0, legacy: false, offline_alarm: true, created_at: t, adopted_at: t, last_seen: null, last_ip: null, online: false, connected: false,
      connected_at: null, remote: null, identify: false, update: null, state_at: null, schema: { title: name, metrics: {}, commands: [], alarms: [], widgets: [] }, state: null,
    };
    this.devices.push(d);
    this.addAudit("device", "added manually", { user: admin, device: d });
    this.publish(d);
    return { device: this.summary(d), token, ws_url: this.serverInfo().ws_url };
  }

  private editDevice(admin: Dict, d: Dev, b: Dict) {
    const changed: Dict = {};
    for (const k of ["name", "color", "icon", "notes", "sort", "offline_alarm"]) {
      if (b[k] !== undefined && b[k] !== null && b[k] !== d[k]) changed[k] = d[k] = b[k];
    }
    if (Object.keys(changed).length) {
      this.addAudit("device", "settings changed", { user: admin, device: d, detail: changed });
      this.publish(d);
      if (changed.name && d.online) this.logLine(d.id, `web: renamed to '${d.name}'`);
    }
    return this.summary(d);
  }

  private removeDevice(admin: Dict, d: Dev, purge: boolean) {
    this.devices = this.devices.filter((x) => x !== d);
    this.addAudit("device", `removed${purge ? " with its history" : ""}`, { user: admin, device: d });
    if (purge) {
      for (const s of this.series.filter((x) => x.device_id === d.id)) this.rec.delete(s.id);
      this.series = this.series.filter((x) => x.device_id !== d.id);
      this.events = this.events.filter((e) => e.device_id !== d.id);
    }
    for (const [key, a] of this.alarms) if (a.device_id === d.id) this.alarms.delete(key);
    this.custom = this.custom.filter((r) => r.device_id !== d.id);
    this.dirty = true;
    this.emit({ type: "device_removed", id: d.id });
    this.flushAlarms();
    if (d.who === "matrix" && d.cid) this.matrixAt = now() + 60; // its computer is still out there with the join key and asks again
    return { ok: true };
  }

  private adopt(admin: Dict, d: Dev, b: Dict) {
    if (d.status !== "pending") throw new HttpError(404, "That join request is gone.");
    const t = now();
    Object.assign(d, { status: "adopted", adopted_at: t, token_hint: `atd_…${b64(4)}`, online: true, connected: true, connected_at: t });
    if (b.name) d.name = String(b.name).slice(0, 60);
    d.state = this.exportOf(d);
    this.ensureSeries(d);
    this.addAudit("device", "adopted", { user: admin, device: d });
    this.publish(d);
    this.emit({ type: "state", id: d.id, state: clone(d.state), t });
    this.logLine(d.id, `web: online as '${d.name}'`);
    this.logLine(d.id, "matrix formed: 24 induction cells, 6 providers");
    return this.summary(d);
  }

  private async command(u: Dict, d: Dev, b: Dict) {
    if (d.status !== "adopted") return { ok: false, msg: "No such device." };
    const cmd = String(b.cmd ?? "");
    const args: Dict = b.args && typeof b.args === "object" ? b.args : {};
    const spec = asList(d.schema?.commands).find((c) => c.id === cmd);
    if (!spec) return { ok: false, msg: `This device has no '${cmd}' command.` };
    if (ROLE_RANK[u.role] < ROLE_RANK[spec.role ?? "operator"]) return { ok: false, msg: `Your account needs the ${spec.role} role for this.` };
    const label = spec.label || cmd;
    const detail = { cmd, args };
    if (!d.online) {
      this.addAudit("cmd", label, { user: u, device: d, detail, ok: false, result: "device offline" });
      return { ok: false, msg: `${d.name} is offline.` };
    }
    const entry = this.addAudit("cmd", label, { user: u, device: d, detail });
    await wait(180 + Math.random() * 380); // the PLC answers on its next scan
    const src = `web ${u.username}`;
    let ok: boolean;
    let msg: string;
    if (cmd === "sys.identify") {
      this.identifyUntil[d.id] = now() + 15;
      this.logLine(d.id, `web: identify requested`);
      [ok, msg] = [true, "identifying for 15 s"];
    } else if (cmd === "sys.reboot") {
      this.logLine(d.id, `reboot requested (${src})`);
      this.goDown(d, 6, () => this.backUp(d));
      [ok, msg] = [true, "rebooting"];
    } else if (cmd === "sys.update") {
      this.logLine(d.id, `update: installing ${args.ref ?? "main"} (${src})`);
      this.goDown(d, 9, () => {
        d.fw = { ...d.fw, sha: SHA_NEW, ref: args.ref ?? "main", installed: Date.now(), last_update: { ok: true, ref: args.ref ?? "main", t: Date.now() } };
        d.update = { ref: "main", latest: SHA_NEW, behind: 0 };
        this.backUp(d);
        this.logLine(d.id, `updated to ${args.ref ?? "main"} at ${SHA_NEW.slice(0, 7)}`);
        this.addAudit("device", "software update finished", { device: d, ok: true, result: `ref ${args.ref ?? "main"}` });
      });
      [ok, msg] = [true, `installing ${args.ref ?? "main"} and rebooting`];
    } else {
      [ok, msg] = this.plant.command(d.who, cmd, args, src);
    }
    this.finishAudit(entry, ok, msg);
    return { ok, msg };
  }

  private goDown(d: Dev, seconds: number, then: () => void) {
    window.setTimeout(() => {
      Object.assign(d, { online: false, connected: false });
      this.pause(d, true);
      this.publish(d);
      this.down[d.id] = { until: now() + seconds, then };
    }, 400);
  }

  private backUp(d: Dev) {
    const t = now();
    Object.assign(d, { online: true, connected: true, connected_at: t });
    this.pause(d, false);
    const started = { chem: "CHEM PLC started", fusion: "FUSION PLC started", celestial: "started", matrix: "matrix monitor started" }[d.who];
    this.logLine(d.id, started);
    this.logLine(d.id, `web: online as '${d.name}'`);
    this.publish(d);
  }

  private pause(d: Dev, on: boolean) {
    if (d.who === "chem") {
      this.plant.chem.safe = on; // outputs to their safe state while the computer restarts
      if (on) this.plant.machines.forEach((m) => (m.out = false));
    } else if (d.who === "fusion") this.plant.fusion.paused = on;
    else if (d.who === "celestial") this.plant.cel.paused = on;
  }
}

function passwordProblem(pw: string): string | null {
  if (pw.length < 10) return "Use at least 10 characters.";
  if (pw.length > 256) return "Use at most 256 characters.";
  if (new Set(pw).size < 4) return "Use more different characters.";
  return null;
}

let server: DemoServer | null = null;
export function demoServer(): DemoServer {
  return (server ??= new DemoServer());
}

export { HttpError };

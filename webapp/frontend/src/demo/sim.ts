/* The plant behind the demo build.

   Chemical PLC: a port of the scan in computers/chem-plc/engine.lua (start below the low level, stop
   above the high level, inputs must be above their minimum, HAND stops at the overflow limit).
   Fusion PLC: the state machine of computers/fusion-plc/fengine.lua with the same simple reactor
   physics as tools/ccsim. Celestial station: the night skip. Induction matrix: a self-describing
   device that asks to join after a short while.

   History from before the page was opened is made up from pure functions of time, so every query
   returns the same numbers and the live simulation continues exactly where the made-up part ends. */
import seed from "./seed.json";

const S = seed as Record<string, any>;
export const T0 = Math.floor(Date.now() / 1000); // the moment the demo started

export const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
const even = (v: number) => Math.round(v / 2) * 2;
const pct = (v: number) => Math.round(v * 100);

/** Repeatable noise in [-1, 1] for time t and channel k. */
export function noise(t: number, k: number): number {
  const x = Math.sin(t * 12.9898 + k * 78.233) * 43758.5453;
  return (x - Math.floor(x)) * 2 - 1;
}

export function hhmm(h: number): string {
  const m = Math.floor((((h % 24) + 24) % 24) * 60);
  return `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
}

/** Same as weblink.slug in lib/weblink.lua. */
export const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "");

export type Who = "chem" | "fusion" | "celestial" | "matrix";
export type Result = [boolean, string];

// ====================================================================== chemical plant
interface Tank { tag: string; name: string; chem: string; cap: number; level: number; drain: number }
interface Need { tag: string; min: number }
interface Machine {
  name: string; tags: string[]; needs: Need[]; low: number; high: number;
  mode: "AUTO" | "OFF" | "HAND"; req: boolean; out: boolean; state: string; why: string; fill: number;
}

const SEED_TANKS: any[] = S["chem-plc"].state.tanks;
const SEED_MACHINES: any[] = S["chem-plc"].state.machines;
const needsOf = (m: any): Need[] => (Array.isArray(m.needs) ? m.needs : []);

/** Each machine fills its tank(s) in a rise phase and the base drains them in a fall phase. */
const CYCLES = SEED_MACHINES.map((m, i) => ({ low: m.low, high: m.high, rise: 105 + 19 * i, fall: 160 + 37 * ((i * 5) % 8), phase: (61 * i * i) % 300 }));
const PRODUCER: Record<string, [number, number]> = {};
SEED_MACHINES.forEach((m, i) => (m.tags as string[]).forEach((tag, j) => (PRODUCER[tag] = [i, j])));

/** The story of the demo: the night shift switched the brine separator off a few minutes ago. */
const BRINE = Math.max(0, SEED_MACHINES.findIndex((m) => m.name === "Separator brine"));
export const T_BRINE_OFF = T0 - 400;
const BRINE_END: Record<string, number> = { CL2: 0.42, NA: 0.16 };

/** A smooth, always-forward time warp: cycles run a little faster or slower, like a real base. */
const warp = (i: number, t: number) => t + 38 * Math.sin((2 * Math.PI * t) / 1700 + i) + 22 * Math.sin((2 * Math.PI * t) / 640 + 2 * i);

function cycle(i: number, t: number) {
  const c = CYCLES[i];
  const p = c.rise + c.fall;
  const u = (((warp(i, t) + c.phase) % p) + p) % p;
  return u < c.rise
    ? { level: c.low + (c.high - c.low) * (u / c.rise), rising: true }
    : { level: c.high - (c.high - c.low) * ((u - c.rise) / c.fall), rising: false };
}

export function synthRunning(i: number, t: number): boolean {
  if (i === BRINE && t >= T_BRINE_OFF) return false;
  return cycle(i, t).rising;
}

export function synthTank(tag: string, t: number): number {
  const [i, j] = PRODUCER[tag] ?? [0, 0];
  const shape = (x: number) => x * (1 - 0.07 * j) + 0.03 * j;
  let lvl: number;
  if (i === BRINE && t >= T_BRINE_OFF && BRINE_END[tag] !== undefined) {
    const start = shape(cycle(i, T_BRINE_OFF).level);
    lvl = start + (BRINE_END[tag] - start) * Math.min(1, (t - T_BRINE_OFF) / (T0 - T_BRINE_OFF));
  } else {
    lvl = shape(cycle(i, t).level);
  }
  return clamp(lvl + 0.0015 * noise(t, tag.length * 7 + j), 0, 1);
}

/** Machine starts and stops in a past time window, for the event log backlog. */
export function synthMachineEvents(t1: number, t2: number): { t: number; text: string }[] {
  const out: { t: number; text: string }[] = [];
  SEED_MACHINES.forEach((m, i) => {
    let prev = synthRunning(i, t1);
    for (let t = t1 + 1; t <= t2; t++) {
      const run = synthRunning(i, t);
      if (run !== prev) out.push({ t, text: run ? `${m.name}: START` : `${m.name}: stop (${i === BRINE && t >= T_BRINE_OFF ? "mode OFF" : "level OK"})` });
      prev = run;
    }
  });
  return out.sort((a, b) => a.t - b.t);
}

// ====================================================================== fusion reactor (made-up past)
export const T_OUTAGE = T0 - Math.round(26.5 * 3600); // yesterday it was stopped for 80 minutes
export const T_OUTAGE_END = T_OUTAGE + 80 * 60;
const baseStorage = (t: number) => 0.76 + 0.07 * Math.sin((2 * Math.PI * t) / 5400) + 0.03 * Math.sin((2 * Math.PI * t) / 1300 + 1) + 0.003 * noise(t, 91);
const OUT_DROP = 0.00008;

export function synthStorage(t: number): number {
  if (t >= T_OUTAGE && t < T_OUTAGE_END) return clamp(baseStorage(T_OUTAGE) - OUT_DROP * (t - T_OUTAGE), 0, 1);
  if (t >= T_OUTAGE_END) {
    const deficit = baseStorage(T_OUTAGE_END) - (baseStorage(T_OUTAGE) - OUT_DROP * (T_OUTAGE_END - T_OUTAGE));
    return clamp(baseStorage(t) - deficit * Math.exp(-(t - T_OUTAGE_END) / 1500), 0, 1);
  }
  return baseStorage(t);
}

const autoRate = (storage: number) => clamp(even(2 + clamp((0.9 - storage) / 0.7, 0, 1) * 96), 2, 98);
const outage = (t: number) => t >= T_OUTAGE && t < T_OUTAGE_END;

export function synthFusion(key: string, t: number): number | null {
  const off = outage(t);
  const rate = off ? 0 : autoRate(synthStorage(t));
  switch (key) {
    case "rate":
    case "target":
      return rate;
    case "storage":
      return synthStorage(t);
    case "ignited":
      return off ? 0 : 1;
    case "laser":
      return t >= T_OUTAGE_END && t < T_OUTAGE_END + 14 ? 0.5 + 0.035 * (t - T_OUTAGE_END) : 1;
    case "prod":
      return rate * 1.6e5;
    case "plasma":
      return off ? 300 + 1.7e8 * Math.exp(-(t - T_OUTAGE) / 8) : 1.3e8 + rate * 2.2e6 + 6e5 * noise(t, 5);
    case "case":
      return off ? 300 + 5.5e7 * Math.exp(-(t - T_OUTAGE) / 14) : 4e7 + rate * 9e5 + 2e5 * noise(t, 6);
    case "fuel.D2":
      return synthTank("D2", t);
    case "fuel.T2":
      return synthTank("T2", t);
  }
  return null;
}

// ====================================================================== celestial (made-up past)
const DAY_S = 600; // 06:00 to 18:00 at 1.2 game hours per real minute, then the night is skipped
const GAME_RATE = 12 / DAY_S;
const CEL_PHASE = T0 - (17.35 - 6) / GAME_RATE; // the game clock reads 17:21 when the demo opens
export const PULSES0 = 1312;

export const synthGame = (t: number) => 6 + ((((t - CEL_PHASE) % DAY_S) + DAY_S) % DAY_S) * GAME_RATE;
export const synthPulses = (t: number) => PULSES0 + Math.floor((t - CEL_PHASE) / DAY_S) - Math.floor((T0 - CEL_PHASE) / DAY_S);

/** Night skips in a past window (fusion asks, celestial pulses, fusion sees the sunrise). */
export function synthNightEvents(t1: number, t2: number): { t: number; who: Who; text: string }[] {
  const out: { t: number; who: Who; text: string }[] = [];
  const first = Math.ceil((t1 - CEL_PHASE) / DAY_S);
  for (let k = first; CEL_PHASE + k * DAY_S <= t2; k++) {
    const t = CEL_PHASE + k * DAY_S;
    const n = synthPulses(t + 1);
    out.push({ t: t - 2, who: "fusion", text: "night (18:00) - asking CELESTIAL for sunrise" });
    out.push({ t: t - 1, who: "celestial", text: `sunrise pulse #${n} at 18:00 (FUSION)` });
    out.push({ t: t + 1, who: "fusion", text: "sunrise done, game time 06:01" });
  }
  return out;
}

// ====================================================================== the live plant
export class Plant {
  now = T0;
  tanks: Tank[];
  machines: Machine[];
  chem = { fault: false, fault_text: "", estop_ok: true, hh: 0.97, stale_s: 6, msgs: 18420, scan_ms: 0.4, scan_max: 4.2, up: 0, safe: false };
  fusion = {
    state: "RUNNING", mode: "AUTO" as "AUTO" | "HAND", hand_rate: 20, rate: 0, target: 0, why: "", ready: true, ready_why: "ready - press START",
    fault: false, fault_text: "", laser: 1, plasma: 300, case: 300, ignited: true, prod: 0, storage: 0.7, starts: 41, scans: 0, msgs: 9120,
    firing: false, last_ramp: 0, start_req: null as string | null, stop_req: null as string | null, paused: false,
    sun: { want: false, done: 1183 },
  };
  cel = { time: 17.35, pulses: PULSES0, pulsing: 0, last_pulse: T0 - 590, last_id: String((T0 - 590) * 1000), refused: "", refused_at: 0, jump_at: 0, paused: false };
  matrix = { lines: "ON" as "ON" | "OFF", reserve: 30, shedding: false };
  private load = 0;

  constructor(private log: (who: Who, text: string) => void) {
    this.tanks = SEED_TANKS.map((t) => {
      const [i, j] = PRODUCER[t.tag] ?? [0, 0];
      const c = CYCLES[i];
      // sodium and chlorine run out over the first minutes: the alarm part of the demo
      const drain = t.tag === "NA" ? 0.0008 : t.tag === "CL2" ? 0.0006 : ((c.high - c.low) / c.fall) * (1 + 0.08 * j);
      return { tag: t.tag, name: t.name, chem: t.chem, cap: t.cap, level: synthTank(t.tag, T0), drain };
    });
    this.machines = SEED_MACHINES.map((m, i) => {
      const c = CYCLES[i];
      const primary = this.tanks.find((t) => t.tag === m.tags[0]);
      return {
        name: m.name, tags: m.tags, needs: needsOf(m), low: m.low, high: m.high, mode: i === BRINE ? "OFF" : "AUTO",
        req: synthRunning(i, T0), out: synthRunning(i, T0), state: "STOP", why: "", fill: (c.high - c.low) / c.rise + (primary?.drain ?? 0.003),
      };
    });
    const f = this.fusion;
    f.storage = synthStorage(T0);
    f.rate = f.target = autoRate(f.storage);
    f.plasma = 1.3e8 + f.rate * 2.2e6;
    f.case = 4e7 + f.rate * 9e5;
    f.prod = f.rate * 1.6e5;
    this.cel.time = synthGame(T0);
    this.scanChem(true);
  }

  tank(tag: string) {
    return this.tanks.find((t) => t.tag === tag);
  }
  level(tag: string) {
    return this.tank(tag)?.level ?? 0;
  }
  get night() {
    return this.cel.time >= 18 || this.cel.time < 6;
  }

  step(now: number): void {
    const dt = clamp(now - this.now, 0, 2);
    this.now = now;
    if (dt <= 0) return;
    this.physics(dt, now);
    if (!this.chem.safe) this.scanChem(false);
    if (!this.fusion.paused) this.scanFusion(now);
    if (!this.cel.paused) this.scanCelestial(now);
    this.chem.up += dt;
  }

  // ------------------------------------------------------------ physics
  private physics(dt: number, now: number) {
    for (const t of this.tanks) t.level = clamp(t.level - t.drain * dt * (1 + 0.15 * noise(now, t.tag.length)), 0, 1);
    for (const m of this.machines) {
      if (!m.out || this.chem.safe) continue;
      if (m.needs.some((n) => this.level(n.tag) < 0.02)) continue;
      for (const n of m.needs) {
        const t = this.tank(n.tag);
        if (t) t.level = clamp(t.level - m.fill * 0.35 * dt, 0, 1);
      }
      for (const tag of m.tags) {
        const t = this.tank(tag);
        if (t) t.level = clamp(t.level + m.fill * dt, 0, 1);
      }
    }
    // fusion reactor
    const f = this.fusion;
    if (!f.firing) f.laser = Math.min(1, f.laser + 0.035 * dt);
    if (f.firing && f.laser > 0.5 && !f.ignited) {
      f.plasma += 1.6e7 * dt;
      f.laser = Math.max(0, f.laser - 0.05 * dt);
    }
    const fuelOk = this.level("D2") > 0.01 && this.level("T2") > 0.01;
    if (!f.ignited && f.plasma >= 1e8 && f.rate > 0 && fuelOk) f.ignited = true;
    if (f.ignited && (f.rate <= 0 || !fuelOk)) f.ignited = false;
    let tp = 300;
    let tc = 300;
    if (f.ignited) {
      tp = 1.3e8 + f.rate * 2.2e6;
      tc = 4e7 + f.rate * 9e5;
      f.prod = f.rate * 1.6e5;
      for (const tag of ["D2", "T2"]) {
        const t = this.tank(tag);
        if (t) t.level = clamp(t.level - (f.rate * 18 * dt) / t.cap, 0, 1);
      }
    } else f.prod = 0;
    const k = 1 - Math.exp(-dt / 6);
    if (!(f.firing && !f.ignited)) f.plasma += (tp - f.plasma) * k;
    f.case += (tc - f.case) * k * 0.6;
    // the base uses power in waves; non-essential lines off saves about a third
    const m = this.matrix;
    m.shedding = m.lines === "ON" && f.storage < m.reserve / 100;
    this.load = (0.0032 + 0.0022 * Math.sin(now / 47)) * (m.lines === "OFF" || m.shedding ? 0.65 : 1);
    f.storage = clamp(f.storage + (f.prod / 1.6e5) * 0.00018 * dt - this.load * dt, 0, 1);
    // game time; the celestial pulse turns night into morning a moment later
    const c = this.cel;
    c.time += GAME_RATE * dt;
    if (c.time >= 24) c.time -= 24;
    if (c.jump_at && now >= c.jump_at) {
      c.jump_at = 0;
      c.time = 6.0 + GAME_RATE * 0.5;
    }
    if (c.pulsing && now - c.pulsing > 1.2) c.pulsing = 0;
    if (c.refused && now - c.refused_at > 150) c.refused = "";
  }

  // ------------------------------------------------------------ chemical PLC (engine.lua)
  private scanChem(init: boolean) {
    const ch = this.chem;
    this.machines.forEach((m) => {
      let why: string | null = null;
      let anyLow = false;
      let allHigh = true;
      let anyHH = false;
      for (const tag of m.tags) {
        const lvl = this.level(tag);
        if (lvl < m.low) anyLow = true;
        if (lvl <= m.high) allHigh = false;
        if (lvl >= ch.hh) anyHH = true;
      }
      if (anyLow) m.req = true;
      else if (allHigh) m.req = false;
      for (const n of m.needs) if (!why && this.level(n.tag) <= n.min) why = `${n.tag} below ${pct(n.min)}%`;
      let run = false;
      let state = "STOP";
      if (ch.fault) why = ch.fault_text;
      if (m.mode === "OFF") [state, why] = ["OFF", "mode OFF"];
      else if (why) state = "BLOCKED";
      else if (m.mode === "HAND") {
        if (anyHH) [state, why] = ["BLOCKED", "tank full (HH)"];
        else run = true;
      } else {
        run = m.req;
        why = run ? "filling" : "level OK";
      }
      if (run) [state, why] = ["RUN", why ?? "hand"];
      if (!init && m.out !== run) this.log("chem", m.name + (run ? ": START" : `: stop (${why})`));
      m.out = run;
      m.state = state;
      m.why = why ?? "";
    });
    ch.msgs += 10;
    ch.scan_ms = Math.abs(noise(this.now, 3)) > 0.97 ? 2 + Math.abs(noise(this.now, 4)) * 3 : 0.25 + 0.3 * Math.abs(noise(this.now, 2));
    ch.scan_max = Math.max(ch.scan_max, ch.scan_ms);
  }

  // ------------------------------------------------------------ fusion PLC (fengine.lua)
  private go(state: string, msg?: string) {
    const f = this.fusion;
    if (f.state !== state) this.log("fusion", state + (msg ? `: ${msg}` : ""));
    f.state = state;
  }

  private scanFusion(now: number) {
    const f = this.fusion;
    const minr = 2;
    const maxr = 98;
    f.scans++;
    f.msgs += 2;
    const fuelLow = ["D2", "T2"].find((tag) => this.level(tag) < 0.05);
    f.ready_why = fuelLow ? `${fuelLow} below 5% - not enough fuel to start` : "ready - press START";
    f.ready = !fuelLow;
    let cmd: number | undefined;
    if (f.fault) [cmd, f.why] = [0, f.fault_text];
    else if (f.stop_req && f.state !== "OFF") this.go("STOPPING", `by ${f.stop_req}`);
    f.firing = false;
    switch (f.state) {
      case "OFF":
        f.why = f.ready_why;
        if (f.ignited) this.go("RUNNING", "reactor already burning - taking over");
        else if (f.start_req) {
          if (f.ready) {
            f.starts++;
            f.why = "start requested";
            this.go("CHARGING", `start by ${f.start_req}`);
          } else this.log("fusion", `start refused: ${f.ready_why}`);
        }
        break;
      case "CHARGING":
        if (f.laser < 0.94) f.why = `charging laser ${pct(f.laser)}%`;
        else {
          f.why = "laser charged - firing";
          this.go("FIRING");
        }
        break;
      case "FIRING":
        cmd = minr;
        f.firing = true;
        f.why = `heating plasma ${Math.min(100, Math.round((f.plasma / 1e8) * 100))}% of ignition temperature`;
        if (f.ignited) this.go("RUNNING", "ignited");
        else if (f.plasma >= 1e8) this.go("IGNITING");
        break;
      case "IGNITING":
        [cmd, f.why] = [minr, "waiting for ignition"];
        if (f.ignited) this.go("RUNNING", "ignited");
        break;
      case "STOPPING":
        [cmd, f.why] = [0, "stopping (injection 0)"];
        if (!f.ignited) this.go("OFF", "reaction stopped");
        break;
    }
    if (f.state === "RUNNING") {
      if (!f.ignited) {
        f.fault = true;
        f.fault_text = "reaction stopped unexpectedly (fuel?)";
        this.log("fusion", `FAULT: ${f.fault_text}`);
        f.state = "FAULT";
        cmd = 0;
      } else {
        let tgt: number;
        let w: string;
        if (f.mode === "HAND") [tgt, w] = [f.hand_rate, "HAND rate"];
        else [tgt, w] = [minr + clamp((0.9 - f.storage) / 0.7, 0, 1) * (maxr - minr), `storage ${pct(f.storage)}%`];
        const low = ["D2", "T2"].find((tag) => this.level(tag) < 0.1);
        if (low) [tgt, w] = [minr, `${low} low - minimum rate`];
        tgt = clamp(even(tgt), minr, maxr);
        f.target = tgt;
        f.why = w;
        let cur = f.rate > 0 ? f.rate : minr;
        if (cur !== tgt && now - f.last_ramp >= 2) {
          f.last_ramp = now;
          cur = tgt > cur ? Math.min(cur + 2, tgt) : Math.max(cur - 2, tgt);
        }
        cmd = clamp(even(cur), minr, maxr);
      }
    }
    if (f.state !== "RUNNING") f.target = cmd ?? 0;
    if (cmd !== undefined) f.rate = cmd;
    f.start_req = f.stop_req = null;
    // night skip: ask the celestial station at dusk, see the sunrise
    const tod = this.cel.time;
    if (!f.sun.want && this.night) {
      f.sun.want = true;
      this.log("fusion", `night (${hhmm(tod)}) - asking CELESTIAL for sunrise`);
    } else if (f.sun.want && !this.night) {
      f.sun.want = false;
      f.sun.done++;
      this.log("fusion", `sunrise done, game time ${hhmm(tod)}`);
    }
  }

  // ------------------------------------------------------------ celestial station
  private scanCelestial(now: number) {
    const c = this.cel;
    if (this.fusion.sun.want && this.night && !c.pulsing && !c.jump_at && now - c.last_pulse >= 20) this.pulse(now, "FUSION");
  }

  private pulse(now: number, who: string) {
    const c = this.cel;
    c.pulses++;
    c.pulsing = now;
    c.last_pulse = now;
    c.last_id = String(Math.round(now * 1000));
    c.jump_at = now + 1.5;
    c.refused = "";
    this.log("celestial", `sunrise pulse #${c.pulses} at ${hhmm(c.time)} (${who})`);
  }

  // ------------------------------------------------------------ remote commands (what the PLCs answer)
  command(who: Who, cmd: string, a: Record<string, any>, src: string): Result {
    if (who === "chem") return this.chemCommand(cmd, a, src);
    if (who === "fusion") return this.fusionCommand(cmd, a, src);
    if (who === "celestial") return this.celCommand(cmd, src);
    return this.matrixCommand(cmd, a, src);
  }

  private chemCommand(cmd: string, a: Record<string, any>, src: string): Result {
    const m = this.machines[Number(a.machine) - 1];
    switch (cmd) {
      case "set_mode": {
        if (!m) return [false, "unknown machine"];
        const old = m.mode;
        if (old !== a.mode) this.log("chem", `${m.name}: mode ${old} -> ${a.mode} (${src})`);
        m.mode = a.mode;
        return [true, `${m.name}: ${old} -> ${a.mode}`];
      }
      case "all_off":
        this.machines.forEach((x) => (x.mode = "OFF"));
        this.log("chem", `all machines OFF (${src})`);
        return [true, "all machines OFF"];
      case "reset":
        return [true, "no active fault"];
      case "set_limits": {
        if (!m) return [false, "unknown machine"];
        const lo = Number(a.low);
        const hi = Number(a.high);
        if (lo < 0.01 || hi > 0.99 || hi - lo < 0.05) return [false, `${m.name}: need 1% <= START < STOP <= 99%, at least 5% apart`];
        [m.low, m.high] = [lo, hi];
        this.log("chem", `settings applied: ${m.name} (${src})`);
        return [true, `${m.name}: start below ${pct(lo)}%, stop above ${pct(hi)}%`];
      }
      case "set_tuning": {
        const hh = a.hh ?? this.chem.hh;
        const st = a.stale_s ?? this.chem.stale_s;
        if (hh < 0.5 || hh > 0.99) return [false, "HAND overflow stop must be 50..99%"];
        if (st < 2 || st > 60) return [false, "signal timeout must be 2..60 s"];
        [this.chem.hh, this.chem.stale_s] = [hh, st];
        this.log("chem", `settings applied (${src})`);
        return [true, `HAND overflow stop ${pct(hh)}%, signal timeout ${Math.round(st)} s`];
      }
    }
    return [false, "unknown command"];
  }

  private fusionCommand(cmd: string, a: Record<string, any>, src: string): Result {
    const f = this.fusion;
    switch (cmd) {
      case "start":
        if (f.state !== "OFF") return [false, `the reactor is ${f.state}`];
        if (!f.ready) return [false, `not ready: ${f.ready_why}`];
        f.start_req = src;
        return [true, "start requested"];
      case "stop":
        if (f.state === "OFF") return [true, "the reactor is already off"];
        f.stop_req = src;
        return [true, "stop requested"];
      case "reset":
        if (!f.fault) return [true, "no active fault"];
        [f.fault, f.fault_text, f.state] = [false, "", "OFF"];
        this.log("fusion", `fault reset (${src})`);
        return [true, "fault reset requested"];
      case "set_mode": {
        const old = f.mode;
        if (old !== a.mode) this.log("fusion", `mode ${old} -> ${a.mode} (${src})`);
        f.mode = a.mode;
        return [true, `rate control ${old} -> ${a.mode}`];
      }
      case "set_hand_rate": {
        const r = clamp(even(Number(a.rate)), 2, 98);
        if (r !== f.hand_rate) this.log("fusion", `HAND rate ${r} (${src})`);
        f.hand_rate = r;
        return [true, `HAND rate ${r}`];
      }
    }
    return [false, "unknown command"];
  }

  private celCommand(cmd: string, src: string): Result {
    if (cmd !== "pulse") return [false, "unknown command"];
    if (!this.night) {
      const why = `not night here (${hhmm(this.cel.time)})`;
      this.cel.refused = why;
      this.cel.refused_at = this.now;
      this.log("celestial", `pulse refused: ${why} (${src})`);
      return [false, why];
    }
    if (this.cel.jump_at) return [false, "already pulsing"];
    this.pulse(this.now, src);
    return [true, `sunrise pulse #${this.cel.pulses}`];
  }

  private matrixCommand(cmd: string, a: Record<string, any>, src: string): Result {
    const m = this.matrix;
    if (cmd === "set_lines") {
      if (m.lines !== a.state) this.log("matrix", `non-essential lines ${a.state} (${src})`);
      m.lines = a.state;
      return [true, `non-essential lines ${a.state}`];
    }
    if (cmd === "set_reserve") {
      m.reserve = Number(a.pct);
      this.log("matrix", `reserve ${m.reserve}% (${src})`);
      return [true, `reserve ${m.reserve}%`];
    }
    return [false, "unknown command"];
  }

  // ------------------------------------------------------------ what each computer reports (state messages)
  exportChem() {
    const metrics: Record<string, number> = {};
    const tanks = this.tanks.map((t) => {
      metrics[`tank.${t.tag}`] = t.level;
      return { tag: t.tag, name: t.name, chem: t.chem, level: t.level, amount: t.level * t.cap, cap: t.cap, status: "OK", age: 0.2 + 0.25 * Math.abs(noise(this.now, t.cap + t.tag.length)) };
    });
    const machines = this.machines.map((m) => {
      metrics[`run.${slug(m.name)}`] = m.out ? 1 : 0;
      return { name: m.name, mode: m.mode, state: m.state, why: m.why, out: m.out, out_ok: true, tags: m.tags, low: m.low, high: m.high, needs: m.needs.length ? m.needs : {} };
    });
    const ch = this.chem;
    metrics["plc.scan_ms"] = ch.scan_ms;
    const f = this.fusion;
    return {
      v: 2, remote: true, tanks, machines, metrics,
      plc: { fault: ch.fault, fault_text: ch.fault_text, estop_ok: ch.estop_ok, hh: ch.hh, stale_s: ch.stale_s, msgs: ch.msgs, uptime: Math.round(ch.up), bad: 0, scan_ms: ch.scan_ms, scan_max: ch.scan_max, channel: 4200, remote: true },
      links: { FUSION: { ok: !f.paused, lost: f.paused, fault: f.fault, state: f.state, rate: f.rate } },
    };
  }

  exportFusion() {
    const f = this.fusion;
    const fuel = ["D2", "T2"].map((tag) => {
      const t = this.tank(tag)!;
      return { tag, name: tag === "D2" ? "Deuterium" : "Tritium", status: "OK", level: t.level, amount: t.level * t.cap, cap: t.cap };
    });
    const fuelMachines = this.machines.filter((m) => m.tags.includes("D2") || m.tags.includes("T2"));
    return {
      v: 2, remote: true, state: f.state, mode: f.mode, why: f.why, ready: f.ready, ready_why: f.ready_why, fault: f.fault, fault_text: f.fault_text,
      estop_ok: true, rate: f.rate, target: f.target, hand_rate: f.hand_rate, minr: 2, maxr: 98, rate_max: 98,
      reactor: { ok: true, ignited: f.ignited, plasma: f.plasma, case: f.case, prod: f.prod, ign_temp: 1e8, max_plasma: 1.3e8 + f.rate * 2.2e6, max_case: 4e7 + f.rate * 9e5, min_rate: 2 },
      storage: f.storage, laser: f.laser, laser_min: 0.94, laser_relay: f.firing, storage_band: { low: 0.2, high: 0.9 },
      fuel, fuel_start_min: 0.05, fuel_low: 0.1, temp_unit: "C",
      links: { CHEM: { ok: !this.chem.safe, lost: this.chem.safe, fault: this.chem.fault, fault_text: "", fuel: fuelMachines.map((m) => ({ name: m.name, mode: m.mode, state: m.state, why: m.why })) } },
      sun: { dusk: 18, dawn: 6, peer: "CELESTIAL", tod: this.cel.time, pulses: this.cel.pulses, want: f.sun.want, done: f.sun.done, peer_ok: !this.cel.paused },
      stats: { uptime: Math.round(this.now - T0 + 86000), msgs: f.msgs, starts: f.starts, scans: f.scans, scan_ms: 0 },
      metrics: {
        rate: f.rate, target: f.target, plasma: f.plasma, case: f.case, prod: f.prod, storage: f.storage, laser: f.laser, ignited: f.ignited ? 1 : 0,
        "fuel.D2": fuel[0].level, "fuel.T2": fuel[1].level,
      },
    };
  }

  exportCelestial() {
    const c = this.cel;
    const st: Record<string, any> = {
      v: 2, remote: true, dusk: 18, dawn: 6, relay: "computer back", side: "back", master: "FUSION", night: this.night,
      link_ok: !this.fusion.paused, link_lost: this.fusion.paused, relay_ok: true, pulsing: !!c.pulsing, time: c.time, pulses: c.pulses,
      last_id: c.last_id, min_gap: 20, last_pulse_ago: Math.round((this.now - c.last_pulse) * 100) / 100,
      metrics: { time: c.time, pulses: c.pulses },
    };
    if (c.refused) st.refused = c.refused;
    return st;
  }

  exportMatrix() {
    const f = this.fusion;
    const cap = 1.8e10;
    const input = f.prod;
    const output = (this.load * cap) / 20;
    const net = input - output;
    const eta = net > 0 ? ((1 - f.storage) * cap) / (net * 20) : net < 0 ? (f.storage * cap) / (-net * 20) : null;
    return {
      v: 2, remote: true, formed: true, energy: f.storage, input, output, capacity: cap, cells: 24, providers: 6,
      lines: this.matrix.lines, reserve: this.matrix.reserve, shedding: this.matrix.shedding,
      eta: eta == null ? "steady" : `${net > 0 ? "full" : "empty"} in ${eta > 5400 ? `${Math.round(eta / 3600)} h` : `${Math.max(1, Math.round(eta / 60))} min`}`,
      metrics: { energy: f.storage, input, output },
    };
  }
}

// ====================================================================== the device that asks to join
export const MATRIX_SCHEMA = {
  title: "Induction matrix",
  view: "power-matrix",
  icon: "zap",
  fuel_tags: [],
  metrics: {
    energy: { label: "Energy stored", unit: "%", scale: 100, min: 0, max: 1, group: "Matrix" },
    input: { label: "Input", unit: "FE/t", group: "Matrix" },
    output: { label: "Output", unit: "FE/t", group: "Matrix" },
  },
  commands: [
    { id: "set_lines", label: "Non-essential lines", role: "operator", danger: false, args: { state: { t: "enum", values: ["ON", "OFF"] } } },
    { id: "set_reserve", label: "Reserve", role: "operator", danger: false, args: { pct: { t: "int", min: 0, max: 90, step: 5 } } },
    { id: "sys.identify", label: "Identify", role: "operator", danger: false, group: "system", hint: "Shows a banner on the computer's screen and rings an attached speaker", args: {} },
    { id: "sys.reboot", label: "Reboot", role: "admin", danger: true, confirm: "Reboot this computer? Its outputs switch to their safe state while it restarts.", group: "system", args: {} },
  ],
  alarms: [
    { id: "formed", path: "formed", op: "falsy", hyst: 0, delay: 5, sev: "critical", text: "Matrix not formed" },
    { id: "low", path: "energy", op: "lt", value: 0.15, hyst: 0.02, delay: 10, sev: "warning", text: "Energy below 15 %" },
    { id: "shed", path: "shedding", op: "truthy", hyst: 0, delay: 5, sev: "info", text: "Below the reserve: non-essential lines are shed" },
  ],
  widgets: [
    { w: "status", label: "Structure", path: "formed", ok_text: "Formed", bad_text: "Not formed" },
    { w: "bar", label: "Energy stored", path: "energy", min: 0, max: 1, unit: "%", scale: 100 },
    { w: "stat", label: "Input", path: "input", unit: "FE/t" },
    { w: "stat", label: "Output", path: "output", unit: "FE/t" },
    { w: "segmented", label: "Non-essential lines", path: "lines", values: ["ON", "OFF"], cmd: "set_lines", arg: "state" },
    { w: "slider", label: "Reserve", path: "reserve", min: 0, max: 90, step: 5, unit: "%", cmd: "set_reserve", arg: "pct" },
    {
      w: "kv", label: "Details", items: [
        { path: "capacity", label: "Capacity", unit: "FE" }, { path: "cells", label: "Induction cells" },
        { path: "providers", label: "Induction providers" }, { path: "eta", label: "At this rate" },
      ],
    },
  ],
};

export const SEEDS = S;

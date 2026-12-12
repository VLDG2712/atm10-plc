import type { TempUnit } from "./theme";

export const isNum = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);

export function pct(v: unknown, digits = 0): string {
  return isNum(v) ? `${(v * 100).toFixed(digits)}%` : "–";
}

export function num(v: unknown, digits = 0): string {
  if (!isNum(v)) return "–";
  return v.toLocaleString("en-US", { maximumFractionDigits: digits, minimumFractionDigits: digits });
}

/** SI prefixes for big numbers: "1.28 M", "530 k", "42" */
export function siParts(v: number, digits = 3): [string, string] {
  const a = Math.abs(v);
  const units: [number, string][] = [[1e12, "T"], [1e9, "G"], [1e6, "M"], [1e3, "k"]];
  for (const [n, u] of units) if (a >= n) return [String(Number((v / n).toPrecision(digits))), u];
  return [a >= 100 ? String(Math.round(v)) : String(Number(v.toPrecision(digits))), ""];
}

export function si(v: unknown, digits = 3): string {
  if (!isNum(v)) return "–";
  const [n, u] = siParts(v, digits);
  return u ? `${n} ${u}` : n;
}

/** Mekanism amounts in mB: small ones in mB, large ones in buckets */
export function fluid(mB: unknown): string {
  if (!isNum(mB)) return "–";
  if (mB < 10_000) return `${Math.round(mB).toLocaleString("en-US")} mB`;
  const b = mB / 1000;
  if (b < 1_000_000) return `${b.toLocaleString("en-US", { maximumFractionDigits: b < 100 ? 1 : 0 })} B`;
  return `${(b / 1e6).toFixed(2)} M B`;
}

export function power(feT: unknown): string {
  if (!isNum(feT)) return "–";
  const [n, u] = siParts(feT);
  return `${n} ${u}FE/t`;
}

export function temp(k: unknown, unit: TempUnit): string {
  if (!isNum(k)) return "–";
  let v = k;
  let suffix = "K";
  if (unit === "C") {
    v = k - 273.15;
    suffix = "°C";
  } else if (unit === "F") {
    v = (k - 273.15) * 1.8 + 32;
    suffix = "°F";
  }
  const a = Math.abs(v);
  if (a >= 1e6) return `${(v / 1e6).toFixed(a >= 1e8 ? 0 : 1)} M${suffix}`;
  if (a >= 1e3) return `${(v / 1e3).toFixed(1)} k${suffix}`;
  return `${Math.round(v)} ${suffix}`;
}

export function gameClock(h: unknown): string {
  if (!isNum(h)) return "–";
  const hh = Math.floor(h) % 24;
  const mm = Math.floor((h % 1) * 60);
  return `${String(hh).padStart(2, "0")}:${String(mm).padStart(2, "0")}`;
}

export function clock(ts: number, seconds = true): string {
  return new Date(ts * 1000).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: seconds ? "2-digit" : undefined, hourCycle: "h23" });
}

export function dateTime(ts: number): string {
  const d = new Date(ts * 1000);
  const today = new Date();
  const sameDay = d.toDateString() === today.toDateString();
  const y = new Date(today);
  y.setDate(today.getDate() - 1);
  const time = d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
  if (sameDay) return time;
  if (d.toDateString() === y.toDateString()) return `Yesterday ${time}`;
  return `${d.toLocaleDateString([], { day: "numeric", month: "short" })} ${time}`;
}

export function ago(ts: number | null | undefined, now = Date.now() / 1000): string {
  if (!ts) return "never";
  const s = Math.max(0, now - ts);
  if (s < 5) return "just now";
  if (s < 60) return `${Math.floor(s)} s ago`;
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  if (s < 86400) return `${Math.floor(s / 3600)} h ago`;
  return dateTime(ts);
}

export function duration(s: unknown): string {
  if (!isNum(s)) return "–";
  if (s < 60) return `${Math.floor(s)} s`;
  if (s < 3600) return `${Math.floor(s / 60)} min`;
  if (s < 86400) return `${Math.floor(s / 3600)} h ${Math.floor((s % 3600) / 60)} min`;
  return `${Math.floor(s / 86400)} d ${Math.floor((s % 86400) / 3600)} h`;
}

export function shortSha(sha?: string | null) {
  return sha ? sha.slice(0, 7) : "unknown";
}

/** value of a metric for display, using its schema meta */
export function metricText(v: unknown, meta: { unit?: string; scale?: number; digits?: number; kind?: string } = {}, unit: TempUnit = "C"): string {
  if (!isNum(v)) return "–";
  if (meta.kind === "temp") return temp(v, unit);
  if (meta.kind === "bool") return v ? "on" : "off";
  const x = v * (meta.scale ?? 1);
  const digits = meta.digits ?? (Number.isInteger(x) || Math.abs(x) >= 10 ? 0 : 1);
  const body = Math.abs(x) >= 100_000 ? si(x).trim() : num(x, digits);
  return meta.unit ? `${body}${meta.unit === "%" ? "%" : ` ${meta.unit}`}` : body;
}

export const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

import { motion, useSpring, useTransform } from "motion/react";
import { useEffect, useId, useMemo } from "react";
import { formulaRuns } from "../lib/chem";
import { isNum } from "../lib/format";
import { reducedMotion } from "../lib/theme";
import { cx } from "../lib/util";

/** H₂SO₄ instead of H2SO4 */
export function Formula({ tag, className }: { tag: string; className?: string }) {
  return (
    <span className={className}>
      {formulaRuns(tag).map((r, i) => (r.sub ? <sub key={i} className="text-[0.7em]">{r.text}</sub> : <span key={i}>{r.text}</span>))}
    </span>
  );
}

/** Numbers that glide to their new value (only briefly, so the readout never lies for long). */
export function Tween({ value, format, className }: { value: number | null | undefined; format: (v: number) => string; className?: string }) {
  const target = isNum(value) ? value : 0;
  const spring = useSpring(target, { stiffness: 140, damping: 24, mass: 0.6 });
  useEffect(() => {
    if (reducedMotion()) spring.jump(target);
    else spring.set(target);
  }, [target, spring]);
  const text = useTransform(spring, (v) => format(v));
  if (!isNum(value)) return <span className={className}>–</span>;
  return <motion.span className={className}>{text}</motion.span>;
}

export interface Mark {
  v: number;
  kind: "start" | "stop" | "limit" | "band";
  title?: string;
}

/** A Dynamic Tank, drawn as a vessel with the chemical's colour, a moving surface and start/stop marks. */
export function Vessel({ level, color, ok = true, marks = [], w = 56, h = 104, className, title }: {
  level: number | null | undefined;
  color: string;
  ok?: boolean;
  marks?: Mark[];
  w?: number;
  h?: number;
  className?: string;
  title?: string;
}) {
  const id = useId().replace(/:/g, "");
  const pad = 3;
  const iw = w - pad * 2;
  const ih = h - pad * 2;
  const lv = isNum(level) ? Math.max(0, Math.min(1, level)) : 0;
  const surface = pad + ih * (1 - lv);
  const rx = Math.min(12, w * 0.22);
  // The surface is a sine with a 40-unit period that slides 40 units left per loop (.liquid-wave), so the
  // loop is seamless. It spans whole periods from one period left of the tank to well past its right
  // edge: at every moment of the slide it covers the tank's full width.
  const wave = useMemo(() => {
    const P = 40;
    const x0 = pad - P;
    const W = P * (Math.ceil(iw / P) + 3);
    let d = `M ${x0} 4`;
    for (let x = 2; x <= W; x += 2) d += ` L ${x0 + x} ${(4 + Math.sin((x / P) * Math.PI * 2) * 2.2).toFixed(2)}`;
    return d + ` L ${x0 + W} ${ih + 20} L ${x0} ${ih + 20} Z`;
  }, [iw, ih]);
  const fill = ok ? color : `color-mix(in oklab, ${color}, var(--ink-3) 70%)`;
  return (
    <svg viewBox={`0 0 ${w} ${h}`} width={w} height={h} className={cx("shrink-0 overflow-visible", className)} role="img" aria-label={title}>
      <defs>
        <clipPath id={`c${id}`}>
          <rect x={pad} y={pad} width={iw} height={ih} rx={rx - 2} />
        </clipPath>
        <linearGradient id={`g${id}`} x1="0" x2="0" y1="0" y2="1">
          <stop offset="0" stopColor={fill} stopOpacity="0.78" />
          <stop offset="1" stopColor={fill} stopOpacity="1" />
        </linearGradient>
        <linearGradient id={`s${id}`} x1="0" x2="1" y1="0" y2="0">
          <stop offset="0" stopColor="#fff" stopOpacity="0.32" />
          <stop offset="0.35" stopColor="#fff" stopOpacity="0" />
          <stop offset="1" stopColor="#000" stopOpacity="0.08" />
        </linearGradient>
        <pattern id={`h${id}`} width="6" height="6" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
          <rect width="2.2" height="6" fill="var(--warn-strong)" opacity="0.35" />
        </pattern>
      </defs>
      <rect x={1} y={1} width={w - 2} height={h - 2} rx={rx} fill="var(--vessel)" stroke="var(--rule-2)" strokeWidth={1.5} />
      <g clipPath={`url(#c${id})`}>
        <motion.g initial={false} animate={{ y: surface - 4 }} transition={{ type: "spring", stiffness: 60, damping: 16 }}>
          {lv > 0 && (
            <g className={ok ? "liquid-wave" : undefined}>
              <path d={wave} fill={`url(#g${id})`} />
            </g>
          )}
        </motion.g>
        {!ok && <rect x={pad} y={pad} width={iw} height={ih} fill={`url(#h${id})`} />}
        <rect x={pad} y={pad} width={iw} height={ih} fill={`url(#s${id})`} />
        {marks.map((m, i) => {
          const y = pad + ih * (1 - Math.max(0, Math.min(1, m.v)));
          return (
            <g key={i}>
              <title>{m.title}</title>
              <line x1={pad} x2={pad + iw} y1={y} y2={y} stroke="var(--ink)" strokeOpacity={m.kind === "limit" ? 0.55 : 0.38}
                strokeWidth={1.1} strokeDasharray={m.kind === "stop" ? "4 3" : m.kind === "start" ? "1.5 2.5" : "6 2"} />
            </g>
          );
        })}
      </g>
    </svg>
  );
}

/** Horizontal level bar with optional marks (AUTO band, limits). */
export function Bar({ value, min = 0, max = 1, color = "var(--accent)", marks = [], band, className, height = 10 }: {
  value: number | null | undefined;
  min?: number;
  max?: number;
  color?: string;
  marks?: Mark[];
  band?: [number, number];
  className?: string;
  height?: number;
}) {
  const f = isNum(value) ? Math.max(0, Math.min(1, (value - min) / (max - min))) : 0;
  return (
    <div className={cx("relative w-full overflow-hidden rounded-full bg-well shadow-[inset_0_0_0_1px_var(--rule)]", className)} style={{ height }}>
      {band && (
        <div className="absolute inset-y-0 bg-accent-soft" style={{ left: `${((band[0] - min) / (max - min)) * 100}%`, width: `${((band[1] - band[0]) / (max - min)) * 100}%` }} />
      )}
      <motion.div
        className="absolute inset-y-0 left-0 rounded-full"
        style={{ background: color }}
        initial={false}
        animate={{ width: `${f * 100}%` }}
        transition={{ type: "spring", stiffness: 90, damping: 20 }}
      />
      {marks.map((m, i) => (
        <div key={i} title={m.title} className="absolute inset-y-0 w-[2px] bg-ink opacity-50" style={{ left: `calc(${((m.v - min) / (max - min)) * 100}% - 1px)` }} />
      ))}
    </div>
  );
}

/** 270° dial: value arc, target tick, allowed range. */
export function Gauge({ value, target, min = 0, max = 100, lo, hi, size = 168, label, unit, color = "var(--accent)" }: {
  value: number | null | undefined;
  target?: number | null;
  min?: number;
  max?: number;
  lo?: number | null;
  hi?: number | null;
  size?: number;
  label?: string;
  unit?: string;
  color?: string;
}) {
  const r = size / 2 - 12;
  const cxy = size / 2;
  const start = 135;
  const sweep = 270;
  const ang = (v: number) => start + (Math.max(min, Math.min(max, v)) - min) / (max - min) * sweep;
  const pt = (a: number, rr = r) => [cxy + rr * Math.cos((a * Math.PI) / 180), cxy + rr * Math.sin((a * Math.PI) / 180)];
  const arc = (a0: number, a1: number, rr = r) => {
    const [x0, y0] = pt(a0, rr);
    const [x1, y1] = pt(a1, rr);
    return `M ${x0} ${y0} A ${rr} ${rr} 0 ${a1 - a0 > 180 ? 1 : 0} 1 ${x1} ${y1}`;
  };
  const v = isNum(value) ? value : min;
  const len = (Math.PI * 2 * r * sweep) / 360;
  const frac = (Math.max(min, Math.min(max, v)) - min) / (max - min);
  return (
    <svg viewBox={`0 0 ${size} ${size}`} width={size} height={size} className="overflow-visible" role="img" aria-label={`${label ?? ""} ${isNum(value) ? value : ""} ${unit ?? ""}`}>
      <path d={arc(start, start + sweep)} fill="none" stroke="var(--well)" strokeWidth={10} strokeLinecap="round" />
      {isNum(lo) && isNum(hi) && <path d={arc(ang(lo), ang(hi), r + 9)} fill="none" stroke="var(--rule-2)" strokeWidth={2.5} strokeLinecap="round" />}
      <motion.path
        d={arc(start, start + sweep)}
        fill="none"
        stroke={color}
        strokeWidth={10}
        strokeLinecap="round"
        strokeDasharray={len}
        initial={false}
        animate={{ strokeDashoffset: len * (1 - frac) }}
        transition={{ type: "spring", stiffness: 70, damping: 18 }}
      />
      {isNum(target) && (() => {
        const a = ang(target);
        const [x0, y0] = pt(a, r - 9);
        const [x1, y1] = pt(a, r + 9);
        return <line x1={x0} y1={y0} x2={x1} y2={y1} stroke="var(--ink)" strokeWidth={2.5} strokeLinecap="round" />;
      })()}
    </svg>
  );
}

/** Small trend line. */
export function Sparkline({ values, color = "var(--accent)", w = 120, h = 32, min, max, className }: {
  values: (number | null)[];
  color?: string;
  w?: number;
  h?: number;
  min?: number;
  max?: number;
  className?: string;
}) {
  const id = useId().replace(/:/g, "");
  const pts = values.map((v, i) => [i, v] as const).filter((p): p is readonly [number, number] => isNum(p[1]));
  if (pts.length < 2) return <svg width={w} height={h} className={className} />;
  const lo = min ?? Math.min(...pts.map((p) => p[1]));
  const hi = max ?? Math.max(...pts.map((p) => p[1]));
  const span = hi - lo || 1;
  const n = values.length - 1 || 1;
  const xy = pts.map(([i, v]) => [(i / n) * (w - 2) + 1, h - 2 - ((v - lo) / span) * (h - 4)] as const);
  const line = xy.map(([x, y], i) => `${i ? "L" : "M"}${x.toFixed(1)} ${y.toFixed(1)}`).join(" ");
  const area = `${line} L ${xy[xy.length - 1][0]} ${h} L ${xy[0][0]} ${h} Z`;
  return (
    <svg width={w} height={h} viewBox={`0 0 ${w} ${h}`} className={className} aria-hidden>
      <defs>
        <linearGradient id={`sp${id}`} x1="0" x2="0" y1="0" y2="1">
          <stop offset="0" stopColor={color} stopOpacity="0.28" />
          <stop offset="1" stopColor={color} stopOpacity="0" />
        </linearGradient>
      </defs>
      <path d={area} fill={`url(#sp${id})`} />
      <path d={line} fill="none" stroke={color} strokeWidth={1.6} strokeLinejoin="round" strokeLinecap="round" />
    </svg>
  );
}

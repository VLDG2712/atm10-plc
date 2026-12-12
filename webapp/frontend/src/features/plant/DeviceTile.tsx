import { motion } from "motion/react";
import { useShallow } from "zustand/react/shallow";
import { Atom, Cpu, Droplet, Factory, Flame, FlaskConical, Gauge as GaugeIcon, Moon, Sprout, Sun, Zap } from "lucide-react";
import type { ReactNode } from "react";
import { Link } from "react-router";
import { chemColor } from "../../lib/chem";
import { gameClock, metricText, pct, power } from "../../lib/format";
import { useStore } from "../../lib/store";
import type { Device } from "../../lib/types";
import { cx, getPath, list } from "../../lib/util";
import { Bar } from "../../ui/Instruments";

export const ICONS: Record<string, ReactNode> = {
  flask: <FlaskConical />, atom: <Atom />, sun: <Sun />, cpu: <Cpu />, gauge: <GaugeIcon />, factory: <Factory />,
  zap: <Zap />, flame: <Flame />, droplet: <Droplet />, sprout: <Sprout />,
};

export function deviceIcon(d: Device): ReactNode {
  const key = d.icon || d.schema?.icon || { "chem-plc": "flask", "fusion-plc": "atom", celestial: "sun", "item-farm": "sprout" }[d.role] || "cpu";
  return ICONS[key] ?? <Cpu />;
}

/** One line that says how a device is doing, in words. */
export function headline(d: Device): { text: string; tone: "ok" | "warn" | "crit" | "idle" } {
  const s = d.state ?? {};
  if (d.status !== "adopted") return { text: "Waiting for approval", tone: "idle" };
  if (!d.online) return { text: d.connected ? "Connected, no data" : "Offline", tone: "idle" };
  const view = d.schema?.view ?? d.role;
  if (view === "chem-plc") {
    if (s.plc?.fault) return { text: `Fault: ${s.plc.fault_text || "latched"}`, tone: "crit" };
    const ms = list<any>(s.machines);
    const run = ms.filter((m) => m.state === "RUN").length;
    const blocked = ms.filter((m) => m.state === "BLOCKED").length;
    return { text: `${run} of ${ms.length} machines running${blocked ? `, ${blocked} blocked` : ""}`, tone: blocked ? "warn" : "ok" };
  }
  if (view === "fusion-plc") {
    if (s.fault) return { text: `Fault: ${s.fault_text}`, tone: "crit" };
    if (s.state === "RUNNING") return { text: `Burning at ${s.rate ?? 0} mB/t`, tone: "ok" };
    if (s.state === "OFF") return { text: s.ready ? "Off, ready to start" : "Off", tone: "idle" };
    return { text: `${String(s.state).charAt(0)}${String(s.state).slice(1).toLowerCase()}…`, tone: "warn" };
  }
  if (view === "celestial") {
    return { text: `${s.night ? "Night" : "Day"}, ${gameClock(s.time)}`, tone: s.link_lost ? "warn" : "ok" };
  }
  if (view === "item-farm") {
    if (!s.me?.ok) return { text: `ME offline${s.me?.why ? `: ${s.me.why}` : ""}`, tone: "crit" };
    const its = list<any>(s.items);
    const short = its.filter((i) => typeof i.stock === "number" && typeof i.low === "number" && i.stock < i.low).length;
    const blocked = its.filter((i) => i.state === "BLOCKED").length;
    const crafting = its.filter((i) => i.state === "CRAFTING" || i.state === "WAIT").length;
    if (blocked) return { text: `${blocked} of ${its.length} items blocked`, tone: "warn" };
    return { text: crafting ? `Crafting ${crafting} of ${its.length} items` : short ? `${short} items low` : `${its.length} items in stock`, tone: "ok" };
  }
  const w = (d.schema?.widgets ?? []).find((w) => w.w === "stat" || w.w === "status");
  if (w?.w === "stat") return { text: `${w.label}: ${metricText(getPath(s, w.path), w as any)}`, tone: "ok" };
  if (w?.w === "status") {
    const v = getPath(s, w.path);
    const ok = v === ((w as any).ok ?? true);
    return { text: `${w.label}: ${ok ? (w as any).ok_text ?? "OK" : (w as any).bad_text ?? String(v)}`, tone: ok ? "ok" : "warn" };
  }
  return { text: "Online", tone: "ok" };
}

function Mini({ d }: { d: Device }) {
  const s = d.state ?? {};
  const view = d.schema?.view ?? d.role;
  if (!d.online) return <div className="h-6" />;
  if (view === "chem-plc") {
    const tanks = list<any>(s.tanks);
    return (
      <div className="flex h-6 items-end gap-[3px]" aria-hidden>
        {tanks.map((t) => (
          <div key={t.tag} className="relative h-full w-[7px] overflow-hidden rounded-[2px] bg-well" title={`${t.tag} ${pct(t.level)}`}>
            <motion.div className="absolute inset-x-0 bottom-0" style={{ background: t.status === "OK" ? chemColor(t.tag, t.chem) : "var(--ink-3)" }}
              initial={false} animate={{ height: `${Math.max(4, (t.level ?? 0) * 100)}%` }} transition={{ type: "spring", stiffness: 80, damping: 18 }} />
          </div>
        ))}
      </div>
    );
  }
  if (view === "fusion-plc") {
    return (
      <div className="flex h-6 items-center gap-2 text-[12px] text-ink-2">
        <span className="shrink-0">Power</span>
        <Bar value={s.storage} height={7} className="flex-1" />
        <span className="readout shrink-0 text-[13px] text-ink">{s.reactor?.ignited ? power(s.reactor?.prod) : pct(s.storage)}</span>
      </div>
    );
  }
  if (view === "item-farm") {
    const its = list<any>(s.items).slice(0, 4);
    return (
      <div className="flex h-6 items-center gap-2">
        {its.map((i) => (
          <div key={i.tag} className="flex flex-1 items-center gap-1.5 text-[12px] text-ink-2" title={`${i.name}: ${i.stock ?? "–"} / ${i.target ?? "–"}`}>
            <span className="shrink-0 font-semibold">{i.tag}</span>
            <Bar value={i.stock} max={Math.max(i.target ?? 1, 1)} height={7} className="flex-1" />
          </div>
        ))}
      </div>
    );
  }
  if (view === "celestial") {
    const t = typeof s.time === "number" ? s.time : 0;
    return (
      <div className="flex h-6 items-center gap-2 text-[12px] text-ink-2">
        {s.night ? <Moon className="size-3.5" /> : <Sun className="size-3.5" />}
        <div className="relative h-[7px] flex-1 overflow-hidden rounded-full bg-[linear-gradient(90deg,var(--well)_0_25%,var(--accent-soft)_25%_75%,var(--well)_75%)]">
          <div className="absolute top-0 h-full w-[3px] rounded-full bg-ink" style={{ left: `calc(${(t / 24) * 100}% - 1.5px)` }} />
        </div>
        <span className="readout text-[13px] text-ink">{s.pulses ?? 0} skips</span>
      </div>
    );
  }
  return <div className="h-6" />;
}

export function DeviceTile({ d }: { d: Device }) {
  const alarms = useStore(useShallow((st) => st.alarms.filter((a) => a.device_id === d.id && a.active && !a.shelved)));
  const worst = alarms.some((a) => a.sev === "critical") ? "crit" : alarms.some((a) => a.sev === "warning") ? "warn" : alarms.length ? "info" : null;
  const h = headline(d);
  return (
    <Link
      to={`/devices/${d.id}`}
      className={cx(
        "group relative flex min-w-[240px] flex-1 flex-col gap-2 overflow-hidden rounded-[14px] border bg-slab p-3.5 transition-[border-color,transform] hover:-translate-y-px hover:border-rule-2",
        worst === "crit" ? "border-[color-mix(in_oklab,var(--crit),transparent_50%)]" : worst === "warn" ? "border-[color-mix(in_oklab,var(--warn),transparent_55%)]" : "border-rule",
      )}
    >
      {worst && <span className={cx("absolute inset-y-0 left-0 w-[3px]", worst === "crit" ? "bg-crit" : worst === "warn" ? "bg-warn" : "bg-info")} />}
      <div className="flex items-center gap-2.5">
        <span className="grid size-8 shrink-0 place-items-center rounded-[10px] bg-slab-2 text-ink-2 [&>svg]:size-[17px]" style={d.color ? { color: d.color } : undefined}>
          {deviceIcon(d)}
        </span>
        <div className="min-w-0 flex-1">
          <div className="truncate text-[14.5px] font-semibold leading-tight">{d.name}</div>
          <div className={cx("truncate text-[13px]", h.tone === "crit" ? "text-crit" : h.tone === "warn" ? "text-warn" : "text-ink-2")}>{h.text}</div>
        </div>
        <span className={cx("size-2.5 shrink-0 rounded-full", d.online ? "bg-accent" : "shadow-[inset_0_0_0_1.5px_var(--ink-3)]")} title={d.online ? "Online" : "Offline"} />
      </div>
      <Mini d={d} />
      {alarms.length > 0 && (
        <div className={cx("text-[12.5px] font-semibold", worst === "crit" ? "text-crit" : worst === "warn" ? "text-warn" : "text-info")}>
          {alarms.length === 1 ? alarms[0].text : `${alarms.length} alarms`}
        </div>
      )}
    </Link>
  );
}

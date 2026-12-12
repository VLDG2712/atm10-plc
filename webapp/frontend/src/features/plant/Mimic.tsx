import { Popover } from "radix-ui";
import { motion } from "motion/react";
import { AlertTriangle, ArrowUpRight, Zap } from "lucide-react";
import { useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Link } from "react-router";
import { chemColor, chemName } from "../../lib/chem";
import { useCommands } from "../../lib/commands";
import { fluid, pct, si } from "../../lib/format";
import type { Device } from "../../lib/types";
import { cx, list, useMedia } from "../../lib/util";
import { Button } from "../../ui/Button";
import { Formula, Vessel, type Mark } from "../../ui/Instruments";
import { Pill, STATE_LABEL, STATE_TONE } from "../../ui/Pill";
import { Segmented } from "../../ui/Segmented";
import { layoutPlant, TANK_GEOM, type LNode } from "./layout";
import { LimitsEditor } from "../device/LimitsEditor";
import { load, save } from "../../lib/storage";

const MODE_OPTS = [
  { value: "AUTO", label: "Auto" },
  { value: "OFF", label: "Off", tone: "off" as const },
  { value: "HAND", label: "Hand", tone: "caution" as const },
];

function useIntro() {
  const [play] = useState(() => {
    try {
      if (load("atp.intro", true)) return false;
      save("atp.intro", "1", true);
      return true;
    } catch {
      return false;
    }
  });
  return play;
}

export interface MimicProps {
  chem: Device;
  reactors: Device[];
  className?: string;
}

export function Mimic({ chem, reactors, className }: MimicProps) {
  const vertical = useMedia("(max-width: 640px)");
  const state = chem.state ?? {};
  const tanks = list<any>(state.tanks);
  const machines = list<any>(state.machines);
  const rIn = reactors.map((r) => ({
    id: r.id,
    fuel: r.schema?.fuel_tags?.length ? r.schema.fuel_tags : list<any>(r.state?.fuel).map((f) => f.tag),
  }));
  const topo = JSON.stringify([
    tanks.map((t) => t.tag),
    machines.map((m) => [m.name, list(m.tags), list<any>(m.needs).map((n) => n.tag)]),
    rIn,
    vertical,
  ]);
  const L = useMemo(
    () => layoutPlant(tanks.map((t) => ({ tag: t.tag, name: t.name })),
      machines.map((m) => ({ name: m.name, tags: list(m.tags), needs: list<any>(m.needs) })), rIn, vertical),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [topo],
  );

  const wrap = useRef<HTMLDivElement>(null);
  const [avail, setAvail] = useState(0);
  useLayoutEffect(() => {
    const el = wrap.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setAvail(el.clientWidth));
    ro.observe(el);
    setAvail(el.clientWidth);
    return () => ro.disconnect();
  }, []);
  const scale = avail ? Math.max(0.62, Math.min(1.08, avail / L.width)) : 1;
  const intro = useIntro();

  const tankBy = new Map(tanks.map((t) => [t.tag, t]));
  const fillers = new Map<string, any[]>();
  machines.forEach((m) => list<string>(m.tags).forEach((t) => fillers.set(t, [...(fillers.get(t) ?? []), m])));
  const reactorBy = new Map(reactors.map((r) => [r.id, r]));

  const flowing = (from: string, to: string) => {
    const m = from.startsWith("M:") ? machines[+from.slice(2)] : to.startsWith("M:") ? machines[+to.slice(2)] : null;
    if (m) return chem.online && m.state === "RUN";
    if (to.startsWith("R:")) {
      const r = reactorBy.get(to.slice(2));
      return !!(r?.online && r.state?.reactor?.ignited && (r.state?.rate ?? 0) > 0);
    }
    return false;
  };

  if (!tanks.length && !machines.length) return null;

  return (
    <div ref={wrap} className={cx("scroll-thin relative w-full overflow-x-auto overflow-y-hidden", className)}>
      <div style={{ width: L.width * scale, height: L.height * scale }} className="mx-auto">
        <div style={{ width: L.width, height: L.height, transform: `scale(${scale})`, transformOrigin: "0 0" }} className="relative">
          <svg width={L.width} height={L.height} className="absolute inset-0 overflow-visible" aria-hidden>
            {L.edges.map((e) => {
              const r = intro ? Math.min(...[e.from, e.to].map((id) => L.nodes.find((n) => n.id === id)?.rank ?? 0)) : 0;
              return (
                <motion.g key={e.id} initial={intro ? { opacity: 0 } : false} animate={{ opacity: 1 }} transition={{ delay: 0.15 + r * 0.14, duration: 0.3 }}>
                  <motion.path d={e.d} fill="none" stroke="var(--pipe)" strokeWidth={8} strokeLinecap="round" strokeLinejoin="round"
                    initial={intro ? { pathLength: 0 } : false} animate={{ pathLength: 1 }} transition={{ delay: 0.15 + r * 0.14, duration: 0.7, ease: "easeInOut" }} />
                  <path d={e.d} fill="none" stroke="var(--pipe-core)" strokeWidth={3.5} strokeLinecap="round" strokeLinejoin="round" />
                </motion.g>
              );
            })}
            {L.edges.map((e) => {
              const tank = tankBy.get(e.tag);
              const color = chemColor(e.tag, tank?.chem);
              const on = flowing(e.from, e.to);
              return on ? (
                <g key={`f${e.id}`}>
                  <path d={e.d} fill="none" stroke={color} strokeOpacity={0.28} strokeWidth={8} strokeLinecap="round" strokeLinejoin="round" />
                  <path d={e.d} fill="none" stroke={color} strokeWidth={3.5} strokeLinecap="round" strokeLinejoin="round" strokeDasharray="5 7" className="pipe-flow" />
                </g>
              ) : null;
            })}
          </svg>
          {L.nodes.map((n) => (
            <motion.div
              key={n.id}
              className="absolute"
              style={{ left: n.x, top: n.y, width: n.w, height: n.h }}
              initial={intro ? { opacity: 0, scale: 0.92 } : false}
              animate={{ opacity: 1, scale: 1 }}
              transition={{ delay: intro ? 0.08 + n.rank * 0.14 : 0, type: "spring", stiffness: 260, damping: 24 }}
            >
              {n.kind === "machine" && <MachineNode n={n} chem={chem} vertical={vertical} />}
              {n.kind === "tank" && <TankNode t={n.ref} live={tankBy.get(n.ref.tag)} chem={chem} fillers={fillers.get(n.ref.tag) ?? []} vertical={vertical} machines={machines} />}
              {n.kind === "reactor" && <ReactorNode dev={reactorBy.get(n.ref.id)} vertical={vertical} />}
            </motion.div>
          ))}
        </div>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------- machines
function MachineNode({ n, chem, vertical }: { n: LNode; chem: Device; vertical: boolean }) {
  const m = list<any>(chem.state?.machines)[n.ref.index] ?? {};
  const tone = chem.online ? STATE_TONE[m.state] ?? "idle" : "off";
  const running = chem.online && m.state === "RUN";
  return (
    <Popover.Root>
      <Popover.Trigger asChild>
        <button
          className={cx(
            "group relative flex size-full flex-col justify-center overflow-hidden rounded-[12px] border bg-slab text-left transition-[border-color,box-shadow] hover:border-rule-2 hover:shadow-panel",
            m.state === "BLOCKED" && chem.online ? "border-[color-mix(in_oklab,var(--warn),transparent_45%)]" : "border-rule",
            vertical ? "px-2 py-1.5" : "px-3 py-2",
          )}
          aria-label={`${m.name}: ${STATE_LABEL[m.state] ?? m.state}, mode ${m.mode}`}
        >
          <span className={cx("absolute inset-y-0 left-0 w-[3px] transition-colors", running ? "bg-accent" : m.state === "BLOCKED" && chem.online ? "bg-warn" : "bg-transparent")} />
          <span className={cx("block font-semibold leading-tight [font-stretch:88%]", vertical ? "line-clamp-2 text-[11.5px]" : "truncate text-[13.5px]")}>{m.name}</span>
          <span className={cx("mt-1 flex items-center gap-1.5", vertical && "mt-0.5")}>
            <span className={cx("relative inline-flex size-2 shrink-0 rounded-full",
              tone === "ok" ? "bg-accent" : tone === "warn" ? "bg-warn" : tone === "off" ? "shadow-[inset_0_0_0_1.5px_var(--ink-3)]" : "bg-ink-3")}>
              {running && <span className="absolute inset-0 animate-ping rounded-full bg-accent opacity-60" />}
            </span>
            {!vertical && <span className="truncate text-[12.5px] text-ink-2">{chem.online ? STATE_LABEL[m.state] ?? m.state : "No data"}</span>}
            <span className={cx("ml-auto rounded-[5px] px-1 text-[10.5px] font-bold [font-stretch:85%]",
              m.mode === "HAND" ? "hatch text-warn shadow-[inset_0_0_0_1px_var(--warn)]" : m.mode === "OFF" ? "text-ink-3 shadow-[inset_0_0_0_1px_var(--rule-2)]" : "text-ink-2 bg-slab-2")}>
              {m.mode === "AUTO" ? "Auto" : m.mode === "OFF" ? "Off" : m.mode === "HAND" ? "Hand" : m.mode}
            </span>
          </span>
        </button>
      </Popover.Trigger>
      <MachinePopover chem={chem} index={n.ref.index} />
    </Popover.Root>
  );
}

function MachinePopover({ chem, index }: { chem: Device; index: number }) {
  const m = list<any>(chem.state?.machines)[index] ?? {};
  const tanks = new Map(list<any>(chem.state?.tanks).map((t) => [t.tag, t]));
  const { run, why, isBusy } = useCommands(chem);
  const [editing, setEditing] = useState(false);
  const reason = why("set_mode");
  return (
    <Popover.Portal>
      <Popover.Content sideOffset={8} collisionPadding={12} className="z-50 w-[300px] rounded-[16px] border border-rule bg-slab p-4 shadow-pop outline-none">
        <div className="flex items-start gap-2">
          <div className="min-w-0 flex-1">
            <div className="text-[16px] font-semibold leading-tight [font-stretch:86%]">{m.name}</div>
            <div className="mt-0.5 text-[13px] text-ink-2">{m.why || "–"}</div>
          </div>
          <Pill tone={chem.online ? STATE_TONE[m.state] ?? "idle" : "off"}>{chem.online ? STATE_LABEL[m.state] ?? m.state : "No data"}</Pill>
        </div>
        <div className="mt-4">
          <div className="mb-1.5 text-[12.5px] text-ink-2">Mode</div>
          <Segmented
            label="Machine mode"
            value={m.mode}
            options={MODE_OPTS}
            disabled={!!reason}
            busy={isBusy("set_mode")}
            onChange={(mode) => run("set_mode", { machine: index + 1, mode })}
          />
          {reason && <div className="mt-1.5 text-[12.5px] text-ink-3">{reason}</div>}
        </div>
        <div className="mt-4 grid grid-cols-2 gap-3 text-[13px]">
          <div>
            <div className="text-ink-2">Fills</div>
            <div className="mt-1 flex flex-wrap gap-1">
              {list<string>(m.tags).map((t) => (
                <span key={t} className="inline-flex items-center gap-1 rounded-md bg-slab-2 px-1.5 py-0.5">
                  <span className="size-2 rounded-full" style={{ background: chemColor(t, tanks.get(t)?.chem) }} />
                  <Formula tag={t} className="font-semibold" />
                  <span className="tnum text-ink-2">{pct(tanks.get(t)?.level)}</span>
                </span>
              ))}
            </div>
          </div>
          <div>
            <div className="text-ink-2">Needs</div>
            <div className="mt-1 flex flex-wrap gap-1">
              {list<any>(m.needs).length ? list<any>(m.needs).map((nd) => (
                <span key={nd.tag} className="inline-flex items-center gap-1 rounded-md bg-slab-2 px-1.5 py-0.5" title={`needs more than ${pct(nd.min)}`}>
                  <Formula tag={nd.tag} className="font-semibold" />
                  <span className="tnum text-ink-2">&gt;{pct(nd.min)}</span>
                </span>
              )) : <span className="text-ink-3">nothing</span>}
            </div>
          </div>
        </div>
        <div className="mt-4 rounded-[12px] bg-slab-2 p-3 text-[13px]">
          {editing ? (
            <LimitsEditor chem={chem} index={index} onDone={() => setEditing(false)} />
          ) : (
            <div className="flex items-center gap-2">
              <div className="flex-1">
                Auto starts below <b className="tnum">{pct(m.low)}</b> and stops above <b className="tnum">{pct(m.high)}</b>
              </div>
              {!why("set_limits") && <Button size="sm" variant="ghost" onClick={() => setEditing(true)}>Change</Button>}
            </div>
          )}
        </div>
        {m.out_ok === false && (
          <div className="mt-3 flex items-center gap-2 text-[13px] text-warn"><AlertTriangle className="size-4" /> Output relay not found</div>
        )}
        <Link to={`/devices/${chem.id}`} className="mt-3 inline-flex items-center gap-1 text-[13px] font-semibold text-accent hover:underline">
          Open {chem.name} <ArrowUpRight className="size-3.5" />
        </Link>
        <Popover.Arrow className="fill-slab" />
      </Popover.Content>
    </Popover.Portal>
  );
}

// ---------------------------------------------------------------- tanks
const SIG: Record<string, string> = { LOST: "Signal lost", FAULT: "Transmitter fault", NONE: "No signal yet" };

function TankNode({ t, live, chem, fillers, vertical, machines }: { t: any; live: any; chem: Device; fillers: any[]; vertical: boolean; machines: any[] }) {
  const ok = chem.online && live?.status === "OK";
  const color = chemColor(t.tag, live?.chem);
  const marks: Mark[] = fillers.flatMap((m) => [
    { v: m.low, kind: "start" as const, title: `${m.name} starts below ${pct(m.low)}` },
    { v: m.high, kind: "stop" as const, title: `${m.name} stops above ${pct(m.high)}` },
  ]).filter((m) => typeof m.v === "number");
  const g = vertical ? TANK_GEOM.v : TANK_GEOM.h;
  const users = machines.filter((m) => list<any>(m.needs).some((nd) => nd.tag === t.tag));
  return (
    <Popover.Root>
      <Popover.Trigger asChild>
        <button className="group relative block size-full text-center" aria-label={`${t.name ?? t.tag}: ${ok ? pct(live?.level) : SIG[live?.status] ?? "no data"}`}>
          <span className="absolute" style={{ left: g.x, top: 0 }}>
            <Vessel level={live?.level} color={color} ok={ok} marks={marks} w={g.w} h={g.h} className="transition-transform group-hover:-translate-y-0.5" />
          </span>
          {vertical ? (
            <span className="pointer-events-none absolute inset-x-0 top-1.5 flex flex-col items-center">
              <Formula tag={t.tag} className="text-[12px] font-bold [text-shadow:0_1px_0_var(--vessel)]" />
            </span>
          ) : null}
          {vertical ? (
            <span className="readout pointer-events-none absolute inset-x-0 bottom-1.5 text-[13px] [text-shadow:0_0_6px_var(--vessel)]">{ok ? pct(live?.level) : "–"}</span>
          ) : (
            <span className="absolute inset-x-0 flex flex-col items-center leading-tight" style={{ top: g.h + 4 }}>
              <span className="flex items-center gap-1">
                {!ok && <AlertTriangle className="size-3.5 text-warn" />}
                <Formula tag={t.tag} className="text-[14px] font-bold" />
              </span>
              <span className={cx("readout text-[15px]", !ok && "text-ink-3")}>{ok ? pct(live?.level, live?.level < 0.1 ? 1 : 0) : "–"}</span>
            </span>
          )}
        </button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content sideOffset={8} collisionPadding={12} className="z-50 w-[280px] rounded-[16px] border border-rule bg-slab p-4 shadow-pop outline-none">
          <div className="flex items-center gap-3">
            <Vessel level={live?.level} color={color} ok={ok} marks={marks} w={40} h={64} />
            <div className="min-w-0">
              <div className="text-[16px] font-semibold leading-tight [font-stretch:86%]">{t.name ?? t.tag}</div>
              <div className="text-[13px] text-ink-2"><Formula tag={t.tag} /> {chemName(live?.chem) ? `· ${chemName(live?.chem)}` : ""}</div>
              <div className="readout mt-1 text-[26px] leading-none">{ok ? pct(live?.level, 1) : "–"}</div>
            </div>
          </div>
          <dl className="mt-3 grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-[13px]">
            <dt className="text-ink-2">Amount</dt>
            <dd className="tnum text-right">{fluid(live?.amount)} of {fluid(live?.cap)}</dd>
            <dt className="text-ink-2">Signal</dt>
            <dd className="text-right">{live?.status === "OK" ? `OK, ${si(live?.age, 2)} s old` : SIG[live?.status] ?? "–"}</dd>
            {fillers.length > 0 && (<><dt className="text-ink-2">Filled by</dt><dd className="text-right">{fillers.map((m) => m.name).join(", ")}</dd></>)}
            {users.length > 0 && (<><dt className="text-ink-2">Used by</dt><dd className="text-right">{users.map((m) => m.name).join(", ")}</dd></>)}
          </dl>
          <Popover.Arrow className="fill-slab" />
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}

// ---------------------------------------------------------------- the reactor
function ReactorNode({ dev, vertical }: { dev?: Device; vertical: boolean }) {
  const s = dev?.state ?? {};
  const lit = !!(dev?.online && s.reactor?.ignited);
  const state: string = dev?.online ? s.state ?? "–" : "Offline";
  const size = vertical ? 80 : 92;
  return (
    <Link to={dev ? `/devices/${dev.id}` : "/devices"} className="group relative flex size-full flex-col items-center justify-start" aria-label={`${dev?.name ?? "Fusion reactor"}: ${state}`}>
      <span className="relative grid place-items-center transition-transform group-hover:scale-[1.03]">
        <Torus lit={lit} heat={lit ? Math.min(1, (s.reactor?.plasma ?? 0) / 2.2e8) : 0} size={size} />
        <span className="absolute flex flex-col items-center text-center leading-tight">
          {lit ? (
            <>
              <span className={cx("readout flex items-center gap-0.5", vertical ? "text-[14px]" : "text-[18px]")}><Zap className="size-3" />{s.rate ?? 0}</span>
              <span className="text-[10px] text-ink-2">mB/t</span>
            </>
          ) : (
            <span className={cx("font-semibold text-ink-2 [font-stretch:82%]", vertical ? "text-[11px]" : "text-[12.5px]")}>{state === "OFF" ? "Off" : state.charAt(0) + state.slice(1).toLowerCase()}</span>
          )}
        </span>
      </span>
      <span className={cx("mt-1 truncate font-semibold [font-stretch:86%]", vertical ? "text-[11px]" : "text-[13px]")}>{dev?.name ?? "Fusion reactor"}</span>
      {!vertical && <span className="text-[11.5px] text-ink-2">{lit ? "burning" : state === "OFF" ? "ready" : ""}</span>}
    </Link>
  );
}

export function Torus({ lit, heat = 0, size = 108 }: { lit: boolean; heat?: number; size?: number }) {
  const id = useId().replace(/:/g, "");
  const c = size / 2;
  return (
    <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`} className="overflow-visible" aria-hidden>
      <defs>
        <radialGradient id={`pl${id}`} cx="50%" cy="50%" r="50%">
          <stop offset="0.45" stopColor="#c86bff" stopOpacity="0" />
          <stop offset="0.68" stopColor="#d18cff" stopOpacity={0.55 + heat * 0.4} />
          <stop offset="0.82" stopColor="#ff7bd5" stopOpacity={0.35 + heat * 0.4} />
          <stop offset="1" stopColor="#ff7bd5" stopOpacity="0" />
        </radialGradient>
      </defs>
      <circle cx={c} cy={c} r={c - 3} fill="var(--slab)" stroke="var(--rule-2)" strokeWidth={1.5} />
      <circle cx={c} cy={c} r={c * 0.56} fill="var(--vessel)" stroke="var(--rule)" strokeWidth={1} />
      {lit ? (
        <>
          <motion.circle cx={c} cy={c} r={c - 6} fill={`url(#pl${id})`} initial={{ opacity: 0.6 }} animate={{ opacity: [0.7, 1, 0.7] }}
            transition={{ duration: 2.4, repeat: Infinity, ease: "easeInOut" }} />
          <circle cx={c} cy={c} r={c * 0.78} fill="none" stroke="#e7a6ff" strokeOpacity={0.75} strokeWidth={2} strokeDasharray="2 9" className="spin-slow" />
        </>
      ) : (
        <circle cx={c} cy={c} r={c * 0.78} fill="none" stroke="var(--rule-2)" strokeWidth={1.5} strokeDasharray="3 6" />
      )}
    </svg>
  );
}

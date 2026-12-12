import { Slider } from "radix-ui";
import { motion } from "motion/react";
import { ArrowUpRight, Moon, Play, RotateCcw, Sun } from "lucide-react";
import { useEffect, useState } from "react";
import { Link } from "react-router";
import { chemColor } from "../../lib/chem";
import { useCommands } from "../../lib/commands";
import { ago, gameClock, isNum, pct, power, temp } from "../../lib/format";
import { usePrefs } from "../../lib/theme";
import type { Device } from "../../lib/types";
import { cx, list, useMedia } from "../../lib/util";
import { Button } from "../../ui/Button";
import { HoldButton } from "../../ui/Dialog";
import { Tip } from "../../ui/Field";
import { Bar, Formula, Gauge, Tween, Vessel } from "../../ui/Instruments";
import { Panel } from "../../ui/Panel";
import { Pill } from "../../ui/Pill";
import { Segmented } from "../../ui/Segmented";
import { Torus } from "../plant/Mimic";
import { DeviceLog } from "./DeviceLog";

const STEPS = ["OFF", "CHARGING", "FIRING", "IGNITING", "RUNNING"] as const;
const STEP_LABEL: Record<string, string> = {
  OFF: "Off", CHARGING: "Charging laser", FIRING: "Firing laser", IGNITING: "Igniting", RUNNING: "Burning", STOPPING: "Stopping", FAULT: "Fault",
};

export const fusionStateLabel = (s?: string) => (s ? STEP_LABEL[s] ?? s : "–");

function Stepper({ state, fault }: { state: string; fault: boolean }) {
  const idx = STEPS.indexOf(state as any);
  const stopping = state === "STOPPING";
  return (
    <ol className="flex w-full items-center gap-1" aria-label="Start sequence">
      {STEPS.map((s, i) => {
        const done = !fault && (idx > i || (stopping && i <= 4));
        const cur = !fault && idx === i;
        return (
          <li key={s} className="flex min-w-0 flex-1 flex-col gap-1.5">
            <div className="relative h-1.5 overflow-hidden rounded-full bg-well">
              <motion.div
                className={cx("absolute inset-y-0 left-0 rounded-full", fault ? "bg-crit" : stopping ? "bg-warn" : "bg-accent")}
                initial={false}
                animate={{ width: done ? "100%" : cur ? (s === "OFF" ? "100%" : "55%") : "0%" }}
                transition={{ type: "spring", stiffness: 120, damping: 22 }}
              />
              {cur && s !== "OFF" && s !== "RUNNING" && <div className="absolute inset-0 animate-pulse bg-accent-soft" />}
            </div>
            <span className={cx("truncate text-[12px] [font-stretch:88%]", cur ? "font-semibold text-ink" : "text-ink-3")}>{STEP_LABEL[s]}</span>
          </li>
        );
      })}
    </ol>
  );
}

function HandRate({ dev }: { dev: Device }) {
  const s = dev.state ?? {};
  const max = s.rate_max ?? 98;
  const [v, setV] = useState<number>(s.hand_rate ?? 10);
  const [dirty, setDirty] = useState(false);
  const { run, why, isBusy } = useCommands(dev);
  useEffect(() => {
    if (!dirty && isNum(s.hand_rate)) setV(s.hand_rate);
  }, [s.hand_rate, dirty]);
  const reason = why("set_hand_rate");
  return (
    <div>
      <div className="flex items-baseline justify-between">
        <span className="text-[13px] text-ink-2">Hand rate</span>
        <span className="readout text-[18px]">{v} <span className="text-[13px] font-normal text-ink-2">mB/t</span></span>
      </div>
      <Slider.Root
        className="relative mt-2 flex h-6 touch-none select-none items-center"
        min={2}
        max={max}
        step={2}
        value={[v]}
        disabled={!!reason}
        onValueChange={([x]) => {
          setV(x);
          setDirty(true);
        }}
        aria-label="Hand injection rate"
      >
        <Slider.Track className="relative h-2 flex-1 overflow-hidden rounded-full bg-well">
          <Slider.Range className="absolute h-full rounded-full bg-accent" />
        </Slider.Track>
        <Slider.Thumb className="block size-5 rounded-full border-2 border-accent bg-slab shadow-[0_1px_4px_rgb(0_0_0/0.25)] outline-none focus-visible:shadow-[0_0_0_4px_var(--accent-soft)]" />
      </Slider.Root>
      <div className="mt-2 flex items-center justify-between gap-2">
        <span className="text-[12.5px] text-ink-3">{reason ?? (s.mode === "HAND" ? "Used while rate control is Hand" : "Used when you switch to Hand")}</span>
        <Button size="sm" variant={dirty ? "primary" : "secondary"} disabled={!dirty || !!reason} busy={isBusy("set_hand_rate")}
          onClick={async () => {
            if (await run("set_hand_rate", { rate: v })) setDirty(false);
          }}>
          Set
        </Button>
      </div>
    </div>
  );
}

export function FusionView({ dev }: { dev: Device }) {
  const s = dev.state ?? {};
  const unit = usePrefs((p) => p.temp);
  const { run, why, isBusy } = useCommands(dev);
  const R = s.reactor ?? {};
  const lit = !!(dev.online && R.ignited);
  const fault = !!s.fault;
  const chem = s.links?.CHEM;
  const sun = s.sun;

  return (
    <div className="grid gap-5">
      <Panel bodyClass="p-0">
        <div className="grid gap-6 p-5 md:grid-cols-[auto_minmax(0,1fr)] md:items-center">
          <div className="relative mx-auto grid place-items-center">
            <Torus lit={lit} heat={lit ? Math.min(1, (R.plasma ?? 0) / 2.2e8) : 0} size={196} />
            <div className="absolute flex flex-col items-center text-center">
              <span className="text-[13px] text-ink-2">Injection</span>
              <Tween value={dev.online ? s.rate : null} format={(v) => String(Math.round(v))} className="readout text-[40px] leading-none" />
              <span className="text-[12.5px] text-ink-2">mB/t, target {s.target ?? "–"}</span>
            </div>
          </div>
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="text-[26px] font-semibold leading-tight">{dev.online ? fusionStateLabel(s.state) : "No data"}</h2>
              {fault && <Pill tone="crit" blink>{s.fault_text || "Fault"}</Pill>}
              {s.estop_ok === false && <Pill tone="crit">E-stop pressed</Pill>}
              <Pill tone={s.mode === "HAND" ? "warn" : "idle"}>{s.mode === "HAND" ? "Hand rate" : "Auto rate"}</Pill>
            </div>
            <p className="mt-1 text-[14.5px] text-ink-2">{dev.online ? s.why || s.ready_why || "–" : "The reactor PLC isn't sending data."}</p>
            <div className="mt-4"><Stepper state={s.state ?? "OFF"} fault={fault} /></div>
            <div className="mt-5 flex flex-wrap items-center gap-2">
              <Tip content={why("start") ?? (s.state === "OFF" && !s.ready ? s.ready_why : undefined)}>
                <span>
                  <Button variant="primary" icon={<Play className="size-4" />} disabled={!!why("start") || s.state !== "OFF" || !s.ready}
                    busy={isBusy("start")} onClick={() => run("start")}>
                    Start reactor
                  </Button>
                </span>
              </Tip>
              <Tip content={why("stop")}>
                <span><HoldButton label="Stop reactor" disabled={!!why("stop") || s.state === "OFF" || fault} onConfirm={() => run("stop", undefined, { skipConfirm: true })} /></span>
              </Tip>
              {fault && (
                <Button icon={<RotateCcw className="size-4" />} disabled={!!why("reset")} busy={isBusy("reset")} onClick={() => run("reset")}>Reset fault</Button>
              )}
            </div>
            <p className="mt-2 text-[12.5px] text-ink-3">Stopping puts the injection rate to 0. Starting again needs a new charged Hohlraum.</p>
          </div>
        </div>
      </Panel>

      <div className="grid gap-5 lg:grid-cols-3">
        <Panel title="Rate control" sub={s.mode === "AUTO" ? "Follows power storage: low storage, high rate" : "Fixed rate"}>
          <div className="flex flex-col items-center">
            <div className="relative">
              <Gauge value={dev.online ? s.rate : null} target={s.target} min={0} max={s.rate_max ?? 98} lo={s.minr} hi={s.maxr} size={176} />
              <div className="absolute inset-0 flex flex-col items-center justify-center">
                <span className="readout text-[30px] leading-none">{dev.online ? s.rate ?? 0 : "–"}</span>
                <span className="text-[12px] text-ink-2">of {s.maxr ?? s.rate_max ?? 98} mB/t</span>
              </div>
            </div>
            <Segmented
              label="Rate control"
              value={s.mode}
              options={[{ value: "AUTO", label: "Auto" }, { value: "HAND", label: "Hand", tone: "caution" }]}
              disabled={!!why("set_mode")}
              busy={isBusy("set_mode")}
              onChange={(mode) => run("set_mode", { mode })}
              className="mt-1"
            />
          </div>
          <div className="mt-5"><HandRate dev={dev} /></div>
        </Panel>

        <Panel title="Reactor" sub={`Temperatures in ${unit === "C" ? "°C" : unit === "F" ? "°F" : "kelvin"}`}>
          <div className="grid gap-4">
            <Reading label="Plasma" value={temp(R.plasma, unit)} sub={`ignites at ${temp(R.ign_temp, unit)}`}>
              <Bar value={R.plasma} max={Math.max(R.max_plasma ?? 0, R.ign_temp ?? 1e8, R.plasma ?? 0) * 1.1} color="linear-gradient(90deg,#c86bff,#ff7bd5)"
                marks={isNum(R.ign_temp) ? [{ v: R.ign_temp, kind: "limit", title: "ignition temperature" }] : []} />
            </Reading>
            <Reading label="Case" value={temp(R.case, unit)} sub={`settles near ${temp(R.max_case, unit)}`}>
              <Bar value={R.case} max={Math.max(R.max_case ?? 1, R.case ?? 0) * 1.15} color="var(--warn-strong)" />
            </Reading>
            <Reading label="Production" value={power(R.prod)} sub={lit ? "while burning" : "not burning"} />
            <Reading label="Laser charge" value={pct(s.laser)} sub={s.laser_relay ? `fires above ${pct(s.laser_min)}` : "fires by itself"}>
              <Bar value={s.laser} color="var(--info)" marks={isNum(s.laser_min) ? [{ v: s.laser_min, kind: "limit", title: "fires at" }] : []} />
            </Reading>
          </div>
        </Panel>

        <Panel title="Fuel and power">
          <div className="flex justify-around gap-4">
            {list<any>(s.fuel).map((f) => (
              <div key={f.tag} className="flex flex-col items-center">
                <Vessel level={f.level} color={chemColor(f.tag)} ok={f.status === "OK"} w={58} h={108}
                  marks={[{ v: s.fuel_start_min ?? 0.05, kind: "limit", title: "needed to start" }, { v: s.fuel_low ?? 0.1, kind: "start", title: "minimum rate below this" }]} />
                <Formula tag={f.tag} className="mt-1.5 text-[15px] font-bold" />
                <span className="readout text-[17px]">{f.status === "OK" ? pct(f.level) : "–"}</span>
                <span className="text-[12px] text-ink-2">{f.name}</span>
              </div>
            ))}
          </div>
          <div className="mt-5">
            <Reading label="Power stored" value={pct(s.storage)} sub={`Auto: max rate at ${pct(s.storage_band?.low)}, minimum at ${pct(s.storage_band?.high)}`}>
              <Bar value={s.storage} height={12} band={s.storage_band ? [s.storage_band.low, s.storage_band.high] : undefined} />
            </Reading>
          </div>
        </Panel>
      </div>

      <div className="grid gap-5 lg:grid-cols-2">
        <Panel title="Links">
          <div className="grid gap-3">
            <LinkRow label="Chemical plant PLC" ok={chem?.ok} lost={chem?.lost}
              detail={chem?.fault ? `fault: ${chem.fault_text}` : list<any>(chem?.fuel).map((f) => `${f.name} ${f.state?.toLowerCase?.() ?? ""}`).join(", ") || "makes the fuel"} />
            {sun && (
              <LinkRow label="Night skip" ok={sun.peer_ok} lost={!sun.peer_ok}
                detail={sun.warn ? sun.warn : sun.want ? "asked for a sunrise" : `${sun.done ?? 0} nights skipped, game time ${gameClock(sun.tod)}`}
                icon={sun.want ? <Moon className="size-4" /> : <Sun className="size-4" />} />
            )}
          </div>
        </Panel>
        <DeviceLog dev={dev} />
      </div>
    </div>
  );
}

function Reading({ label, value, sub, children }: { label: string; value: string; sub?: string; children?: React.ReactNode }) {
  return (
    <div>
      <div className="flex items-baseline justify-between gap-3">
        <span className="text-[13px] text-ink-2">{label}</span>
        <span className="readout text-[18px]">{value}</span>
      </div>
      {children && <div className="mt-1.5">{children}</div>}
      {sub && <div className="mt-1 text-[12px] text-ink-3">{sub}</div>}
    </div>
  );
}

function LinkRow({ label, ok, lost, detail, icon }: { label: string; ok?: boolean; lost?: boolean; detail?: string; icon?: React.ReactNode }) {
  return (
    <div className="flex items-start gap-3 rounded-[12px] bg-slab-2 p-3">
      <span className={cx("mt-1.5 size-2.5 shrink-0 rounded-full", ok ? "bg-accent" : lost ? "bg-warn" : "shadow-[inset_0_0_0_1.5px_var(--ink-3)]")} />
      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-2 text-[14px] font-semibold">{icon}{label}</div>
        <div className="text-[13px] text-ink-2">{ok ? detail : lost ? "Link lost" : "Never heard from it"}</div>
      </div>
    </div>
  );
}

/** compact panel for the plant overview */
export function ReactorSummary({ dev }: { dev: Device }) {
  const s = dev.state ?? {};
  const unit = usePrefs((p) => p.temp);
  const R = s.reactor ?? {};
  const lit = !!(dev.online && R.ignited);
  const small = useMedia("(max-width: 639px)");
  return (
    <Panel title={dev.name} sub={dev.online ? fusionStateLabel(s.state) + (s.why ? `: ${s.why}` : "") : "Offline"}
      actions={<Link to={`/devices/${dev.id}`} className="inline-flex items-center gap-1 text-[13.5px] font-semibold text-accent hover:underline">Open <ArrowUpRight className="size-3.5" /></Link>}>
      <div className="grid grid-cols-[auto_minmax(0,1fr)] items-center gap-x-5 gap-y-4">
        <div className="relative grid place-items-center sm:row-span-2">
          <Torus lit={lit} heat={lit ? Math.min(1, (R.plasma ?? 0) / 2.2e8) : 0} size={small ? 92 : 112} />
          <div className="absolute text-center">
            <div className="readout text-[24px] leading-none">{dev.online ? s.rate ?? 0 : "–"}</div>
            <div className="text-[11px] text-ink-2">mB/t</div>
          </div>
        </div>
        <div className="grid gap-x-5 gap-y-2 min-[440px]:grid-cols-2">
          <div><div className="text-[12.5px] text-ink-2">Production</div><div className="readout text-[19px]">{power(R.prod)}</div></div>
          <div><div className="text-[12.5px] text-ink-2">Plasma</div><div className="readout text-[19px]">{temp(R.plasma, unit)}</div></div>
        </div>
        <div className="col-span-2 grid gap-3 sm:col-span-1 sm:col-start-2">
          <div>
            <div className="flex justify-between text-[12.5px] text-ink-2"><span>Power stored</span><span className="tnum text-ink">{pct(s.storage)}</span></div>
            <Bar value={s.storage} height={8} className="mt-1" band={s.storage_band ? [s.storage_band.low, s.storage_band.high] : undefined} />
          </div>
          <div className="flex gap-4">
            {list<any>(s.fuel).map((f) => (
              <div key={f.tag} className="flex flex-1 items-center gap-2">
                <Formula tag={f.tag} className="w-6 text-[13px] font-bold" />
                <Bar value={f.level} height={6} color={chemColor(f.tag)} className="flex-1" />
                <span className="tnum w-10 text-right text-[12.5px]">{pct(f.level)}</span>
              </div>
            ))}
          </div>
        </div>
      </div>
      {!dev.online && <p className="mt-3 text-[13px] text-ink-3">{dev.state_at ? `Last data ${ago(dev.state_at)}.` : "No data since the server started."}</p>}
    </Panel>
  );
}

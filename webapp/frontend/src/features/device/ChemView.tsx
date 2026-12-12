import { AlertTriangle, Power, RotateCcw } from "lucide-react";
import { useShallow } from "zustand/react/shallow";
import { useState } from "react";
import { chemColor, chemName } from "../../lib/chem";
import { useCommands } from "../../lib/commands";
import { useDeviceSeries, useHistory } from "../../lib/history";
import { duration, fluid, num, pct } from "../../lib/format";
import { isAdmin, sortedDevices, useStore } from "../../lib/store";
import type { Device } from "../../lib/types";
import { cx, list } from "../../lib/util";
import { Button } from "../../ui/Button";
import { HoldButton } from "../../ui/Dialog";
import { Tip } from "../../ui/Field";
import { Formula, Sparkline, Vessel, type Mark } from "../../ui/Instruments";
import { Panel } from "../../ui/Panel";
import { Pill, STATE_LABEL, STATE_TONE } from "../../ui/Pill";
import { Segmented } from "../../ui/Segmented";
import { Mimic } from "../plant/Mimic";
import { DeviceLog } from "./DeviceLog";
import { LimitsEditor } from "./LimitsEditor";

const SIG: Record<string, [string, "ok" | "warn" | "crit" | "idle"]> = {
  OK: ["Signal OK", "ok"], LOST: ["Signal lost", "warn"], FAULT: ["Transmitter fault", "crit"], NONE: ["No signal yet", "idle"],
};

export function ChemView({ dev }: { dev: Device }) {
  const s = dev.state ?? {};
  const plc = s.plc ?? {};
  const { run, why, isBusy } = useCommands(dev);
  const reactors = useStore(useShallow((st) => sortedDevices(st.devices).filter((d) => (d.schema?.view ?? d.role) === "fusion-plc")));
  return (
    <div className="grid gap-5">
      <div className="flex flex-wrap items-center gap-2">
        {plc.fault ? <Pill tone="crit" blink>Fault: {plc.fault_text || "latched"}</Pill> : <Pill tone="ok">System OK</Pill>}
        <Pill tone={plc.estop_ok === false ? "crit" : "idle"}>{plc.estop_ok === false ? "E-stop pressed" : "E-stop released"}</Pill>
        {s.links?.FUSION && <Pill tone={s.links.FUSION.ok ? "idle" : "warn"}>{s.links.FUSION.ok ? "Fusion link OK" : "Fusion link lost"}</Pill>}
        {s.links?.FARM && <Pill tone={s.links.FARM.ok ? "idle" : "warn"}>{s.links.FARM.ok ? "Item stock OK" : s.links.FARM.me_ok === false ? "Item farm: ME offline" : "No item stock"}</Pill>}
        <div className="flex-1" />
        <Tip content={why("reset") ?? (!plc.fault ? "No fault to reset" : plc.estop_ok === false ? "Release the E-stop first" : undefined)}>
          <span>
            <Button icon={<RotateCcw className="size-4" />} disabled={!!why("reset") || !plc.fault} busy={isBusy("reset")} onClick={() => run("reset")}>Reset fault</Button>
          </span>
        </Tip>
        <Tip content={why("all_off")}>
          <span><HoldButton label="Switch all off" disabled={!!why("all_off")} onConfirm={() => run("all_off", undefined, { skipConfirm: true })} /></span>
        </Tip>
      </div>

      <Panel title="Process" bodyClass="p-2 sm:p-4">
        <Mimic chem={dev} reactors={reactors} />
      </Panel>

      <Tanks dev={dev} />
      <Machines dev={dev} />

      <div className="grid gap-5 lg:grid-cols-[minmax(0,0.9fr)_minmax(0,1.1fr)]">
        <PlcPanel dev={dev} />
        <DeviceLog dev={dev} />
      </div>
    </div>
  );
}

function Tanks({ dev }: { dev: Device }) {
  const s = dev.state ?? {};
  const tanks = list<any>(s.tanks);
  const machines = list<any>(s.machines);
  const series = useDeviceSeries(dev.id);
  const ids = tanks.map((t) => series.get(`tank.${t.tag}`)).filter((x): x is number => !!x);
  const hist = useHistory(ids, 3600, 120, 60_000);
  return (
    <Panel title="Tanks" sub="Level, start and stop marks of the machine that fills it, last hour">
      <div className="grid grid-cols-[repeat(auto-fill,minmax(176px,1fr))] gap-3">
        {tanks.map((t) => {
          const ok = dev.online && t.status === "OK";
          const fillers = machines.filter((m) => list<string>(m.tags).includes(t.tag));
          const marks: Mark[] = fillers.flatMap((m) => [
            { v: m.low, kind: "start" as const, title: `${m.name} starts below ${pct(m.low)}` },
            { v: m.high, kind: "stop" as const, title: `${m.name} stops above ${pct(m.high)}` },
          ]);
          const sid = series.get(`tank.${t.tag}`);
          const values = sid ? hist.data?.series[String(sid)]?.v ?? [] : [];
          const color = chemColor(t.tag, t.chem);
          const [sigText, sigTone] = SIG[t.status] ?? ["Unknown", "idle"];
          const filling = fillers.some((m) => m.state === "RUN");
          return (
            <div key={t.tag} className="flex gap-3 rounded-[14px] border border-rule bg-[color-mix(in_oklab,var(--slab),var(--paper)_35%)] p-3">
              <Vessel level={t.level} color={color} ok={ok} marks={marks} w={44} h={96} title={`${t.name} ${pct(t.level)}`} />
              <div className="flex min-w-0 flex-1 flex-col">
                <div className="flex items-baseline gap-1.5">
                  <Formula tag={t.tag} className="text-[16px] font-bold" />
                  {filling && <span className="ml-auto text-[11.5px] font-semibold text-accent">filling</span>}
                </div>
                <div className="truncate text-[12.5px] text-ink-2" title={`${t.name}${chemName(t.chem) ? ` (${chemName(t.chem)})` : ""}`}>{t.name}</div>
                <div className={cx("readout mt-0.5 text-[24px] leading-tight", !ok && "text-ink-3")}>{ok ? pct(t.level, 1) : "–"}</div>
                <div className="tnum truncate text-[12px] text-ink-3">{fluid(t.amount)}</div>
                <Sparkline values={values} color={color} w={92} h={22} min={0} max={1} className="mt-auto" />
                {t.status !== "OK" && <span className={cx("mt-1 text-[12px] font-semibold", sigTone === "crit" ? "text-crit" : "text-warn")}>{sigText}</span>}
              </div>
            </div>
          );
        })}
      </div>
    </Panel>
  );
}

const MODE_OPTS = [
  { value: "AUTO", label: "Auto", title: "Runs between its start and stop levels" },
  { value: "OFF", label: "Off", tone: "off" as const, title: "Never runs" },
  { value: "HAND", label: "Hand", tone: "caution" as const, title: "Runs regardless of level, stops only at the overflow limit" },
];

function Machines({ dev }: { dev: Device }) {
  const s = dev.state ?? {};
  const machines = list<any>(s.machines);
  const { run, why, isBusy } = useCommands(dev);
  const [edit, setEdit] = useState<number | null>(null);
  const reason = why("set_mode");
  return (
    <Panel title="Machines" sub={reason ?? "Change a mode here or by clicking the machine in the diagram"} bodyClass="p-0">
      <ul>
        {machines.map((m, i) => (
          <li key={m.name} className="grid grid-cols-1 items-center gap-x-4 gap-y-2 border-b border-rule px-4 py-3 last:border-0 md:grid-cols-[minmax(160px,1.1fr)_auto_minmax(180px,1fr)_minmax(160px,1fr)]">
            <div className="flex min-w-0 items-center gap-3">
              <Pill tone={dev.online ? STATE_TONE[m.state] ?? "idle" : "off"} className="w-[86px] justify-center">{dev.online ? STATE_LABEL[m.state] ?? m.state : "No data"}</Pill>
              <div className="min-w-0">
                <div className="truncate text-[14.5px] font-semibold">{m.name}</div>
                <div className="flex flex-wrap items-center gap-1 text-[12px] text-ink-2">
                  {list<string>(m.tags).map((t) => <span key={t} className="inline-flex items-center gap-1"><span className="size-1.5 rounded-full" style={{ background: chemColor(t) }} /><Formula tag={t} /></span>)}
                  {list<any>(m.needs).length > 0 && <span className="text-ink-3">from {list<any>(m.needs).map((n) => n.tag).join(", ")}</span>}
                </div>
              </div>
            </div>
            <Segmented label={`${m.name} mode`} size="sm" value={m.mode} options={MODE_OPTS} disabled={!!reason}
              busy={isBusy("set_mode")} onChange={(mode) => run("set_mode", { machine: i + 1, mode })} />
            <div className="text-[13px]">
              {edit === i ? (
                <LimitsEditor chem={dev} index={i} onDone={() => setEdit(null)} />
              ) : (
                <button className="group text-left disabled:cursor-default" disabled={!!why("set_limits")} onClick={() => setEdit(i)}>
                  <span className="text-ink-2">Auto between </span>
                  <span className="tnum font-semibold">{pct(m.low)}</span>
                  <span className="text-ink-2"> and </span>
                  <span className="tnum font-semibold">{pct(m.high)}</span>
                  {!why("set_limits") && <span className="ml-2 text-[12.5px] font-semibold text-accent opacity-0 transition-opacity group-hover:opacity-100">Change</span>}
                </button>
              )}
            </div>
            <div className={cx("text-[13px]", m.state === "BLOCKED" ? "text-warn" : "text-ink-2")}>
              {m.out_ok === false && <span className="mr-1 inline-flex items-center gap-1 text-warn"><AlertTriangle className="size-3.5" />relay missing.</span>}
              {m.why || "–"}
            </div>
          </li>
        ))}
      </ul>
    </Panel>
  );
}

function PlcPanel({ dev }: { dev: Device }) {
  const p = dev.state?.plc ?? {};
  const me = useStore((s) => s.me);
  const { run, why, isBusy } = useCommands(dev);
  const [hh, setHh] = useState<number>(Math.round((p.hh ?? 0.98) * 100));
  const [stale, setStale] = useState<number>(p.stale_s ?? 5);
  const [editing, setEditing] = useState(false);
  const rows: [string, string][] = [
    ["Scan time", `${num(p.scan_ms, 2)} ms (worst ${num(p.scan_max, 2)} ms)`],
    ["Tank messages", num(p.msgs)],
    ["Bad messages", num(p.bad ?? 0)],
    ["Tank channel", String(p.channel ?? "–")],
    ["Uptime", duration(p.uptime)],
    ["Hand overflow stop", pct(p.hh)],
    ["Signal timeout", `${p.stale_s ?? "–"} s`],
    ["Web control", p.remote === false ? "off (SETTINGS page)" : "on"],
  ];
  return (
    <Panel title="PLC" sub="Diagnostics" actions={isAdmin(me) && !why("set_tuning") && !editing ? <Button size="sm" variant="ghost" onClick={() => setEditing(true)}>Tune</Button> : undefined}>
      {editing ? (
        <div className="grid gap-3">
          <label className="grid gap-1 text-[13px]"><span className="text-ink-2">Hand mode stops above (50–99 %)</span>
            <input type="number" min={50} max={99} value={hh} onChange={(e) => setHh(+e.target.value)} className="tnum h-9 rounded-[9px] border border-rule bg-[var(--vessel)] px-2.5 outline-none" /></label>
          <label className="grid gap-1 text-[13px]"><span className="text-ink-2">Signal counts as lost after (2–60 s)</span>
            <input type="number" min={2} max={60} value={stale} onChange={(e) => setStale(+e.target.value)} className="tnum h-9 rounded-[9px] border border-rule bg-[var(--vessel)] px-2.5 outline-none" /></label>
          <div className="flex justify-end gap-2">
            <Button size="sm" variant="ghost" onClick={() => setEditing(false)}>Cancel</Button>
            <Button size="sm" variant="primary" busy={isBusy("set_tuning")} disabled={hh < 50 || hh > 99 || stale < 2 || stale > 60}
              onClick={async () => (await run("set_tuning", { hh: hh / 100, stale_s: stale })) && setEditing(false)}>Apply</Button>
          </div>
        </div>
      ) : (
        <dl className="grid grid-cols-[auto_1fr] gap-x-6 gap-y-1.5 text-[13.5px]">
          {rows.map(([k, v]) => (
            <div key={k} className="contents">
              <dt className="text-ink-2">{k}</dt>
              <dd className="tnum text-right">{v}</dd>
            </div>
          ))}
        </dl>
      )}
      {!editing && dev.state && (
        <p className="mt-3 flex items-center gap-1.5 text-[12.5px] text-ink-3"><Power className="size-3.5" /> Ctrl+T on the PLC switches every output off before it stops.</p>
      )}
    </Panel>
  );
}

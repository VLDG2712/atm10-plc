import { Hammer, Pencil, Sprout } from "lucide-react";
import { useState } from "react";
import { useCommands } from "../../lib/commands";
import { isNum, num } from "../../lib/format";
import type { Device } from "../../lib/types";
import { list } from "../../lib/util";
import { Button } from "../../ui/Button";
import { Tip } from "../../ui/Field";
import { Bar } from "../../ui/Instruments";
import { Panel } from "../../ui/Panel";
import { Pill, type Tone } from "../../ui/Pill";
import { Segmented } from "../../ui/Segmented";
import { DeviceLog } from "./DeviceLog";

const TONE: Record<string, Tone> = { OK: "ok", CRAFTING: "info", WAIT: "accent", BLOCKED: "warn", OFF: "off", "NO ME": "crit" };
const LABEL: Record<string, string> = { OK: "In stock", CRAFTING: "Crafting", WAIT: "Requested", BLOCKED: "Blocked", OFF: "Off", "NO ME": "No ME data" };

function NumField({ label, value, set, min = 0 }: { label: string; value: number; set: (n: number) => void; min?: number }) {
  return (
    <label className="flex flex-col gap-1">
      <span className="text-[12px] text-ink-2">{label}</span>
      <input type="number" min={min} step={1} value={Number.isFinite(value) ? value : ""} onChange={(e) => set(Math.floor(Number(e.target.value)))}
        className="tnum h-9 w-full min-w-0 rounded-[9px] border border-rule bg-[var(--vessel)] px-2.5 text-[15px] outline-none focus:border-[var(--accent-line)]" />
    </label>
  );
}

/** Keep / start below / batch for one item, with the PLC's own rules checked before sending. */
function StockEditor({ dev, index, it, onDone }: { dev: Device; index: number; it: any; onDone: () => void }) {
  const [target, setTarget] = useState<number>(it.target ?? 256);
  const [low, setLow] = useState<number>(it.low ?? 192);
  const [batch, setBatch] = useState<number>(it.batch ?? 64);
  const { run, isBusy } = useCommands(dev);
  const problem =
    !(target >= 1) ? "Keep at least 1." : !(low >= 0) ? "Start level can't be negative." : low >= target ? "Start below must be less than keep." : !(batch >= 1) ? "Batch must be at least 1." : null;
  return (
    <div className="mt-3 rounded-[12px] border border-rule bg-well/40 p-3">
      <div className="grid grid-cols-3 gap-2">
        <NumField label="Keep" value={target} set={setTarget} min={1} />
        <NumField label="Start below" value={low} set={setLow} />
        <NumField label="Per job" value={batch} set={setBatch} min={1} />
      </div>
      <div className="mt-2 min-h-5 text-[12.5px] text-warn">{problem}</div>
      <div className="mt-1 flex justify-end gap-2">
        <Button size="sm" variant="ghost" onClick={onDone}>Cancel</Button>
        <Button size="sm" variant="primary" disabled={!!problem} busy={isBusy("set_stock")}
          onClick={async () => { if (await run("set_stock", { item: index + 1, target, low, batch })) onDone(); }}>
          Apply
        </Button>
      </div>
    </div>
  );
}

function CraftNow({ dev, index, it, onDone }: { dev: Device; index: number; it: any; onDone: () => void }) {
  const [count, setCount] = useState<number>(it.batch ?? 64);
  const { run, isBusy } = useCommands(dev);
  const problem = !(count >= 1) ? "At least 1." : null;
  return (
    <div className="mt-3 flex items-end gap-2 rounded-[12px] border border-rule bg-well/40 p-3">
      <div className="flex-1"><NumField label={`Craft ${it.name} once`} value={count} set={setCount} min={1} /></div>
      <Button size="sm" variant="ghost" onClick={onDone}>Cancel</Button>
      <Button size="sm" variant="primary" disabled={!!problem} busy={isBusy("craft")}
        onClick={async () => { if (await run("craft", { item: index + 1, count })) onDone(); }}>
        Craft
      </Button>
    </div>
  );
}

function ItemCard({ dev, it, index }: { dev: Device; it: any; index: number }) {
  const { run, why, isBusy } = useCommands(dev);
  const [open, setOpen] = useState<null | "edit" | "craft">(null);
  const target = isNum(it.target) ? it.target : 1;
  const max = Math.max(target * 1.25, isNum(it.stock) ? it.stock : 0, 1);
  const tone = TONE[it.state] ?? "idle";
  const low = isNum(it.stock) && isNum(it.low) && it.stock < it.low;
  return (
    <Panel
      title={it.name}
      sub={<span className="font-mono text-[12px]">{it.item}</span>}
      actions={<Pill tone={dev.online ? tone : "off"} blink={it.state === "CRAFTING"}>{dev.online ? LABEL[it.state] ?? it.state : "No data"}</Pill>}
    >
      <div className="flex items-baseline justify-between">
        <span className="readout text-[34px] leading-none">{num(it.stock)}</span>
        <span className="text-[13.5px] text-ink-2">keep <span className="tnum text-ink">{num(it.target)}</span></span>
      </div>
      <Bar className="mt-3" height={12} value={it.stock} max={max} color={low ? "var(--warn)" : "var(--accent)"}
        marks={[
          ...(isNum(it.low) ? [{ v: it.low, kind: "start" as const, title: `crafts below ${num(it.low)}` }] : []),
          { v: target, kind: "stop" as const, title: `stops at ${num(target)}` },
        ]} />
      <div className="mt-1.5 flex justify-between text-[12px] text-ink-3">
        <span>starts below {num(it.low)}</span><span>{num(it.batch)} per job</span>
      </div>

      <dl className="mt-4 grid grid-cols-[auto_1fr] gap-x-6 gap-y-1.5 text-[14px]">
        {it.essence_item && (
          <>
            <dt className="text-ink-2">Essence</dt>
            <dd className="tnum text-right">{num(it.essence)}{it.has_farm && isNum(it.farm_stop) ? <span className="text-ink-3"> / {num(it.farm_stop)}</span> : null}</dd>
          </>
        )}
        {it.has_farm && (
          <>
            <dt className="text-ink-2">Harvester</dt>
            <dd className="text-right">
              {it.farm_ok === false ? <Pill tone="warn">Relay missing</Pill> : <Pill tone={it.farm ? "ok" : "idle"}><Sprout className="size-3.5" />{it.farm ? "Running" : "Stopped"}</Pill>}
            </dd>
          </>
        )}
        {it.craftable === false && (
          <>
            <dt className="text-ink-2">AE2 pattern</dt>
            <dd className="text-right"><Pill tone="warn">Missing</Pill></dd>
          </>
        )}
      </dl>
      {it.why && <p className="mt-3 text-[13px] text-ink-2">{it.why}</p>}

      <div className="mt-4 flex flex-wrap items-center gap-2">
        <Segmented size="sm" value={String(it.mode ?? "")} options={[{ value: "AUTO", label: "Auto" }, { value: "OFF", label: "Off" }]}
          disabled={!!why("set_mode")} busy={isBusy("set_mode")} label={`${it.name} mode`}
          onChange={(m) => run("set_mode", { item: index + 1, mode: m })} />
        <span className="flex-1" />
        <Tip content={why("set_stock") ?? "Change how much to keep"}>
          <span><Button size="sm" variant="ghost" icon={<Pencil className="size-4" />} disabled={!!why("set_stock")} onClick={() => setOpen(open === "edit" ? null : "edit")}>Levels</Button></span>
        </Tip>
        <Tip content={why("craft") ?? "Ask AE2 for a one-off batch"}>
          <span><Button size="sm" variant="ghost" icon={<Hammer className="size-4" />} disabled={!!why("craft")} onClick={() => setOpen(open === "craft" ? null : "craft")}>Craft</Button></span>
        </Tip>
      </div>
      {open === "edit" && <StockEditor dev={dev} index={index} it={it} onDone={() => setOpen(null)} />}
      {open === "craft" && <CraftNow dev={dev} index={index} it={it} onDone={() => setOpen(null)} />}
    </Panel>
  );
}

export function ItemFarmView({ dev }: { dev: Device }) {
  const s = dev.state ?? {};
  const items = list<any>(s.items);
  const me = s.me ?? {};
  const { run, why, isBusy } = useCommands(dev);
  return (
    <div className="grid gap-5">
      <div className="flex flex-wrap items-center gap-3 rounded-[14px] border border-rule bg-slab p-3.5 text-[14px]">
        <span className="text-ink-2">ME system</span>
        <Pill tone={!dev.online ? "off" : me.ok ? "ok" : "crit"}>{!dev.online ? "No data" : me.ok ? "Online" : "Offline"}</Pill>
        {me.ok ? <span className="text-ink-3">{me.name}{me.cpu ? `, CPU ${me.cpu}` : ""}</span> : me.why ? <span className="text-crit">{me.why}</span> : null}
        <span className="flex-1" />
        <span className="text-ink-2">Jobs requested <span className="tnum text-ink">{num(s.plc?.requests)}</span></span>
        <span className="text-ink-2">Refused <span className="tnum text-ink">{num(s.plc?.refused)}</span></span>
        <Tip content={why("all_off")}>
          <span><Button size="sm" variant="quiet-danger" disabled={!!why("all_off")} busy={isBusy("all_off")} onClick={() => run("all_off")}>All off</Button></span>
        </Tip>
      </div>
      <div className="grid gap-5 md:grid-cols-2 xl:grid-cols-3">
        {items.map((it, i) => <ItemCard key={it.tag ?? i} dev={dev} it={it} index={i} />)}
      </div>
      <DeviceLog dev={dev} />
    </div>
  );
}

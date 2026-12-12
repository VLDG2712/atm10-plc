import { useQuery } from "@tanstack/react-query";
import { useShallow } from "zustand/react/shallow";
import { motion } from "motion/react";
import { ArrowUpRight, Cpu, Plus } from "lucide-react";
import { useEffect } from "react";
import { Link } from "react-router";
import { usePageTitle } from "../../app/Shell";
import { get } from "../../lib/api";
import { isAdmin, sortedDevices, useStore } from "../../lib/store";
import type { Device, DeviceEvent } from "../../lib/types";
import { cx } from "../../lib/util";
import { Button } from "../../ui/Button";
import { Empty, Panel } from "../../ui/Panel";
import { AlarmList } from "../alarms/AlarmList";
import { EventFeed } from "../events/EventFeed";
import { ReactorSummary } from "../device/FusionView";
import { DeviceTile } from "./DeviceTile";
import { Mimic } from "./Mimic";

function useStatusLine(devices: Device[]) {
  const conn = useStore((s) => s.conn);
  const counts = useStore((s) => s.counts);
  const offline = devices.filter((d) => !d.online);
  if (conn === "down") return { text: "Can't reach the server right now", tone: "warn" as const };
  if (!devices.length) return { text: "No computers connected yet", tone: "idle" as const };
  if (counts.critical) return { text: `${counts.critical} critical alarm${counts.critical > 1 ? "s" : ""} need attention`, tone: "crit" as const };
  if (counts.warning) return { text: `${counts.warning} warning${counts.warning > 1 ? "s" : ""} active`, tone: "warn" as const };
  if (offline.length === 1) return { text: `${offline[0].name} is offline`, tone: "warn" as const };
  if (offline.length > 1) return { text: `${offline.length} computers are offline`, tone: "warn" as const };
  return { text: "Everything is running normally", tone: "ok" as const };
}

export function PlantPage() {
  usePageTitle("Plant");
  const devices = useStore(useShallow((s) => sortedDevices(s.devices)));
  const me = useStore((s) => s.me);
  const pending = useStore(useShallow((s) => Object.values(s.devices).filter((d) => d.status === "pending")));
  const chem = devices.find((d) => (d.schema?.view ?? d.role) === "chem-plc" && d.state);
  const reactors = devices.filter((d) => (d.schema?.view ?? d.role) === "fusion-plc");
  const status = useStatusLine(devices);

  const events = useQuery({ queryKey: ["events", "recent"], queryFn: () => get<DeviceEvent[]>("/api/events?limit=40") });
  useEffect(() => {
    if (events.data) useStore.getState().seedFeed(events.data);
  }, [events.data]);

  return (
    <div className="flex flex-col gap-5">
      <div className="flex flex-wrap items-end gap-x-6 gap-y-2">
        <div className="min-w-0 flex-1">
          <h1 className="text-[30px] font-semibold leading-tight sm:text-[34px]">Plant</h1>
          <div className="mt-0.5 flex items-center gap-2 text-[15px]">
            <span className={cx("size-2 rounded-full", status.tone === "ok" ? "bg-accent" : status.tone === "crit" ? "bg-crit" : status.tone === "warn" ? "bg-warn" : "bg-ink-3")} />
            <span className={cx(status.tone === "crit" ? "text-crit" : status.tone === "warn" ? "text-warn" : "text-ink-2")}>{status.text}</span>
          </div>
        </div>
        {isAdmin(me) && pending.length > 0 && (
          <Link to="/devices">
            <Button variant="primary" icon={<Cpu className="size-4" />}>
              {pending.length === 1 ? "A computer wants to join" : `${pending.length} computers want to join`}
            </Button>
          </Link>
        )}
      </div>

      {devices.length === 0 ? (
        <Panel>
          <Empty
            icon={<Cpu className="size-5" />}
            title="Connect your first PLC"
            action={isAdmin(me) ? <Link to="/devices"><Button variant="primary" icon={<Plus className="size-4" />}>Connect a computer</Button></Link> : undefined}
          >
            Run <code className="rounded bg-slab-2 px-1 font-mono text-[13px]">webcfg</code> on a computer in the game with this server's join key, then approve it here.
          </Empty>
        </Panel>
      ) : (
        <div className="scroll-thin -mx-4 flex gap-3 overflow-x-auto px-4 pb-1 sm:mx-0 sm:flex-wrap sm:overflow-visible sm:px-0">
          {devices.map((d, i) => (
            <motion.div key={d.id} className="flex min-w-[260px] flex-1 sm:min-w-[250px] sm:max-w-[420px]" initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} transition={{ delay: i * 0.04 }}>
              <DeviceTile d={d} />
            </motion.div>
          ))}
        </div>
      )}

      {chem && (
        <Panel
          title="Process"
          sub={chem.online ? "Live from the chemical plant PLC. Click a machine to change its mode, a tank for details." : `${chem.name} is offline: last known state`}
          actions={<Link to={`/devices/${chem.id}`} className="inline-flex items-center gap-1 text-[13.5px] font-semibold text-accent hover:underline">Open <ArrowUpRight className="size-3.5" /></Link>}
          bodyClass="p-2 sm:p-4"
          className={cx(!chem.online && "opacity-80")}
        >
          <Mimic chem={chem} reactors={reactors} />
          <Legend />
        </Panel>
      )}

      <div className="grid gap-5 lg:grid-cols-[minmax(0,1.15fr)_minmax(0,1fr)]">
        <div className="flex min-w-0 flex-col gap-5">
          {reactors.map((r) => <ReactorSummary key={r.id} dev={r} />)}
          <Panel title="Alarms" actions={<Link to="/alarms" className="text-[13.5px] font-semibold text-accent hover:underline">All alarms</Link>} bodyClass="p-0">
            <AlarmList limit={6} compact />
          </Panel>
        </div>
        <Panel title="Latest events" sub="From every PLC's own log, timed by the server" bodyClass="p-0"
          actions={<Link to="/events" className="text-[13.5px] font-semibold text-accent hover:underline">Event log</Link>}>
          <EventFeed limit={14} />
        </Panel>
      </div>
    </div>
  );
}

function Legend() {
  return (
    <div className="mt-2 flex flex-wrap items-center gap-x-5 gap-y-1 px-2 text-[12.5px] text-ink-2">
      <span className="inline-flex items-center gap-2">
        <svg width="34" height="8" aria-hidden><path d="M2 4 H32" stroke="var(--pipe)" strokeWidth="7" strokeLinecap="round" /><path d="M2 4 H32" stroke="#68cbbd" strokeWidth="3" strokeDasharray="5 7" className="pipe-flow" /></svg>
        product moving
      </span>
      <span className="inline-flex items-center gap-2">
        <svg width="34" height="8" aria-hidden><path d="M2 4 H32" stroke="var(--pipe)" strokeWidth="7" strokeLinecap="round" /><path d="M2 4 H32" stroke="var(--pipe-core)" strokeWidth="3" /></svg>
        idle line
      </span>
      <span className="inline-flex items-center gap-2"><span className="h-0 w-5 border-t border-dashed border-ink-2" />start / stop level</span>
      <span className="inline-flex items-center gap-2"><span className="hatch h-3 w-5 rounded-sm shadow-[inset_0_0_0_1px_var(--warn)]" />hand mode or bad signal</span>
    </div>
  );
}

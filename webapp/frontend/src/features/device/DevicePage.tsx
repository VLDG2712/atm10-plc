import { ArrowLeft, Cpu, MoreHorizontal, Radar, RefreshCcw, Shapes } from "lucide-react";
import { motion } from "motion/react";
import { lazy, Suspense } from "react";
import { Link, useParams, useSearchParams } from "react-router";
import { usePageTitle } from "../../app/Shell";
import { useCommands } from "../../lib/commands";
import { ago } from "../../lib/format";
import { isAdmin, useDevice, useStore } from "../../lib/store";
import type { Device } from "../../lib/types";
import { cx, roleLabel, useNow } from "../../lib/util";
import { Button } from "../../ui/Button";
import { Menu, MenuItem, Tip } from "../../ui/Field";
import { Empty, Skeleton } from "../../ui/Panel";
import { Pill } from "../../ui/Pill";
import { Tabs } from "../../ui/Tabs";
import { PendingCard } from "../devices/PendingCard";
import { deviceIcon } from "../plant/DeviceTile";
import { CelestialView } from "./CelestialView";
import { ChemView } from "./ChemView";
import { DeviceLog } from "./DeviceLog";
import { DeviceSettings } from "./DeviceSettings";
import { FusionView } from "./FusionView";
import { GenericView } from "./GenericView";
import { ItemFarmView } from "./ItemFarmView";

type Tab = "overview" | "trends" | "events" | "settings";

const DeviceTrends = lazy(() => import("./DeviceTrends").then((m) => ({ default: m.DeviceTrends })));

function Heartbeat({ d }: { d: Device }) {
  const beat = useStore((s) => s.beats[d.id]);
  return (
    <span className="relative inline-flex size-2.5">
      {d.online && (
        <motion.span key={beat} className="absolute inset-0 rounded-full bg-accent" initial={{ scale: 1, opacity: 0.6 }} animate={{ scale: 2.6, opacity: 0 }} transition={{ duration: 0.9 }} />
      )}
      <span className={cx("relative size-2.5 rounded-full", d.online ? "bg-accent" : "shadow-[inset_0_0_0_1.5px_var(--ink-3)]")} />
    </span>
  );
}

export function DevicePage() {
  const { id } = useParams();
  const d = useDevice(id);
  const me = useStore((s) => s.me);
  const hydrated = useStore((s) => s.conn === "live" || Object.keys(s.devices).length > 0);
  const [sp, setSp] = useSearchParams();
  const tab = (sp.get("tab") as Tab) || "overview";
  const generic = sp.get("view") === "generic";
  const now = useNow(1000);
  const { run, why, isBusy } = useCommands(d);
  usePageTitle(d?.name ?? "Device");

  if (!d) {
    return hydrated ? (
      <Empty icon={<Cpu className="size-5" />} title="No such device" action={<Link to="/devices"><Button>All devices</Button></Link>}>
        It may have been removed.
      </Empty>
    ) : (
      <div className="grid gap-4"><Skeleton className="h-16 w-80" /><Skeleton className="h-96" /></div>
    );
  }

  const view = generic ? "generic" : d.schema?.view ?? d.role;
  const setTab = (t: Tab) => setSp((p) => { const n = new URLSearchParams(p); if (t === "overview") n.delete("tab"); else n.set("tab", t); return n; }, { replace: true });

  return (
    <div className="flex flex-col gap-5">
      <Link to="/devices" className="inline-flex w-fit items-center gap-1.5 text-[13.5px] text-ink-2 hover:text-ink"><ArrowLeft className="size-4" /> Devices</Link>
      <div className="flex flex-wrap items-start gap-4">
        <span className="grid size-12 shrink-0 place-items-center rounded-[14px] border border-rule bg-slab text-ink-2 [&>svg]:size-6" style={d.color ? { color: d.color } : undefined}>
          {deviceIcon(d)}
        </span>
        <div className="min-w-0 flex-1">
          <h1 className="break-words text-[26px] font-semibold leading-tight sm:text-[28px]">{d.name}</h1>
          <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1.5 text-[13.5px] text-ink-2">
            <span className="inline-flex items-center gap-2"><Heartbeat d={d} />{d.online ? `Online, updated ${ago(d.state_at, now)}` : d.status === "pending" ? "Waiting for approval" : `Offline since ${ago(d.last_seen, now)}`}</span>
            <span>{roleLabel(d.role)}</span>
            {d.cid != null && <span>Computer #{d.cid}{d.label ? ` "${d.label}"` : ""}</span>}
            {d.remote === false && <Pill tone="warn">Web control off on the computer</Pill>}
            {d.identify && <Pill tone="accent">Identifying</Pill>}
            {d.legacy && <Pill tone="info">Legacy PLC_TOKEN</Pill>}
          </div>
        </div>
        {d.status === "adopted" && (
          <div className="flex w-full items-center gap-2 sm:w-auto">
            <Tip content={why("sys.identify") ?? "Shows a banner on the computer's screen and rings its speaker"}>
              <span>
                <Button icon={<Radar className="size-4" />} disabled={!!why("sys.identify")} busy={isBusy("sys.identify")} onClick={() => run("sys.identify")}>Identify</Button>
              </span>
            </Tip>
            <Menu trigger={<Button aria-label="More actions" icon={<MoreHorizontal className="size-4" />} />}>
              <MenuItem icon={<Shapes />} onSelect={() => setSp((p) => { const n = new URLSearchParams(p); if (generic) n.delete("view"); else n.set("view", "generic"); return n; })}>
                {generic ? "Show the designed page" : "Show the generic page"}
              </MenuItem>
              {isAdmin(me) && <MenuItem icon={<RefreshCcw />} disabled={!!why("sys.reboot")} onSelect={() => run("sys.reboot")}>Reboot computer</MenuItem>}
            </Menu>
          </div>
        )}
      </div>

      {d.status === "pending" ? (
        <PendingCard d={d} />
      ) : (
        <>
          <Tabs<Tab>
            value={tab}
            onChange={setTab}
            tabs={[
              { value: "overview", label: "Overview" },
              { value: "trends", label: "Trends" },
              { value: "events", label: "Events" },
              { value: "settings", label: isAdmin(me) ? "Settings" : "Details" },
            ]}
          />
          <motion.div key={tab + view} initial={{ opacity: 0, y: 4 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.18 }}>
            {tab === "overview" &&
              (!d.state ? (
                <Empty icon={<Cpu className="size-5" />} title="No data from this computer yet">
                  {d.connected ? "It's connected; the first update is on its way." : "It shows up here once it connects. Check the web link on the computer (webcfg)."}
                </Empty>
              ) : view === "chem-plc" ? <ChemView dev={d} /> : view === "fusion-plc" ? <FusionView dev={d} /> : view === "celestial" ? <CelestialView dev={d} /> : view === "item-farm" ? <ItemFarmView dev={d} /> : <GenericView dev={d} />)}
            {tab === "trends" && <Suspense fallback={<Skeleton className="h-96" />}><DeviceTrends dev={d} /></Suspense>}
            {tab === "events" && <DeviceLog dev={d} tall />}
            {tab === "settings" && <DeviceSettings dev={d} />}
          </motion.div>
        </>
      )}
    </div>
  );
}

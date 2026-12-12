import { AnimatePresence, motion } from "motion/react";
import { useShallow } from "zustand/react/shallow";
import { ChevronRight, Cpu, DoorClosed, DoorOpen, KeyRound, Plus, RotateCw, ShieldBan } from "lucide-react";
import { useEffect, useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router";
import { toast } from "sonner";
import { usePageTitle } from "../../app/Shell";
import { del, post } from "../../lib/api";
import { ago, clock, shortSha } from "../../lib/format";
import { isAdmin, sortedDevices, useStore } from "../../lib/store";
import type { Device } from "../../lib/types";
import { cx, roleLabel, useNow } from "../../lib/util";
import { Button } from "../../ui/Button";
import { confirmAction, Dialog } from "../../ui/Dialog";
import { CopyField, Input, Label, Select, Textarea } from "../../ui/Field";
import { Empty, Panel } from "../../ui/Panel";
import { Pill } from "../../ui/Pill";
import { Segmented } from "../../ui/Segmented";
import { deviceIcon, headline } from "../plant/DeviceTile";
import { PendingCard } from "./PendingCard";
import { Snippet } from "./Snippet";

export function DevicesPage() {
  usePageTitle("Devices");
  const me = useStore((s) => s.me);
  const devices = useStore(useShallow((s) => sortedDevices(s.devices)));
  const pending = useStore(useShallow((s) => sortedDevices(s.devices, "pending")));
  const rejected = useStore(useShallow((s) => sortedDevices(s.devices, "rejected")));
  const [sp, setSp] = useSearchParams();
  const [adding, setAdding] = useState(sp.get("add") === "1");
  useEffect(() => {
    if (sp.get("add") === "1") {
      setAdding(true);
      setSp((p) => { const n = new URLSearchParams(p); n.delete("add"); return n; }, { replace: true });
    }
  }, [sp, setSp]);
  const admin = isAdmin(me);

  return (
    <div className="flex flex-col gap-5">
      <div className="flex flex-wrap items-end gap-3">
        <div className="min-w-0 flex-1">
          <h1 className="text-[30px] font-semibold leading-tight">Devices</h1>
          <p className="text-[15px] text-ink-2">Every in-game computer that talks to this app. They connect out to the server, nothing in the game has to be reachable.</p>
        </div>
        {admin && <Button variant="primary" icon={<Plus className="size-4" />} onClick={() => setAdding(true)}>Add device</Button>}
      </div>

      <AnimatePresence initial={false}>
        {pending.length > 0 && (
          <motion.section initial={{ opacity: 0, height: 0 }} animate={{ opacity: 1, height: "auto" }} exit={{ opacity: 0, height: 0 }} className="overflow-hidden">
            <h2 className="mb-2 text-[16px] font-semibold">Waiting for approval</h2>
            <div className="grid gap-3 xl:grid-cols-2">
              <AnimatePresence>{pending.map((d) => <PendingCard key={d.id} d={d} />)}</AnimatePresence>
            </div>
          </motion.section>
        )}
      </AnimatePresence>

      <div className={cx("grid gap-5", admin && "xl:grid-cols-[minmax(0,1.6fr)_minmax(340px,1fr)]")}>
        <Panel title={`${devices.length} device${devices.length === 1 ? "" : "s"}`} bodyClass="p-0">
          {devices.length ? (
            <ul>
              {devices.map((d) => <DeviceRow key={d.id} d={d} />)}
            </ul>
          ) : (
            <Empty icon={<Cpu className="size-5" />} title="No devices yet">
              {admin ? "Use the join key on the right, or add one by hand." : "An admin adds them."}
            </Empty>
          )}
        </Panel>
        {admin && <JoinPanel />}
      </div>

      {admin && rejected.length > 0 && (
        <Panel title="Rejected computers" sub="They can't join. Delete the rejection to let one ask again.">
          <ul className="grid gap-2">
            {rejected.map((d) => (
              <li key={d.id} className="flex items-center gap-3 text-[14px]">
                <ShieldBan className="size-4 text-ink-3" />
                <span className="flex-1">{d.schema?.title || roleLabel(d.role)}{d.cid != null ? `, computer #${d.cid}` : ""}{d.label ? ` "${d.label}"` : ""}</span>
                <span className="text-[12.5px] text-ink-3">{ago(d.last_seen)}</span>
                <Button size="sm" variant="ghost" onClick={() => del(`/api/devices/${d.id}`).then(() => toast.success("Rejection deleted"))}>Delete</Button>
              </li>
            ))}
          </ul>
        </Panel>
      )}

      <AddDeviceDialog open={adding} onOpenChange={setAdding} />
    </div>
  );
}

function DeviceRow({ d }: { d: Device }) {
  const nav = useNavigate();
  const now = useNow(5000);
  const alarms = useStore((s) => s.alarms.filter((a) => a.device_id === d.id && a.active && !a.shelved).length);
  const h = headline(d);
  return (
    <li>
      <button onClick={() => nav(`/devices/${d.id}`)} className="group grid w-full grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-x-4 gap-y-1 border-b border-rule px-4 py-3 text-left transition-colors last:border-0 hover:bg-slab-2 md:grid-cols-[auto_minmax(0,1.3fr)_minmax(0,1fr)_minmax(0,0.9fr)_auto]">
        <span className="grid size-10 place-items-center rounded-[12px] bg-slab-2 text-ink-2 [&>svg]:size-[19px]" style={d.color ? { color: d.color } : undefined}>{deviceIcon(d)}</span>
        <span className="min-w-0">
          <span className="block truncate text-[15px] font-semibold">{d.name}</span>
          <span className={cx("block truncate text-[13px]", h.tone === "crit" ? "text-crit" : h.tone === "warn" ? "text-warn" : "text-ink-2")}>{h.text}</span>
        </span>
        <span className="hidden min-w-0 text-[13px] text-ink-2 md:block">
          <span className="block truncate">{roleLabel(d.role)}</span>
          <span className="block truncate text-ink-3">
            {d.fw.ref ? `${d.fw.ref}@${shortSha(d.fw.sha)}` : d.proto === 1 ? "classic link (v1)" : "–"}
            {d.update && d.update.behind ? <span className="ml-1.5 font-semibold text-warn">update available</span> : null}
          </span>
        </span>
        <span className="hidden text-[13px] md:block">
          <span className="flex items-center gap-2">
            <span className={cx("size-2 rounded-full", d.online ? "bg-accent" : "shadow-[inset_0_0_0_1.5px_var(--ink-3)]")} />
            {d.online ? "Online" : "Offline"}
          </span>
          <span className="block text-ink-3">{d.online ? `since ${d.connected_at ? clock(d.connected_at, false) : "–"}` : `seen ${ago(d.last_seen, now)}`}</span>
        </span>
        <span className="flex items-center gap-2">
          {alarms > 0 && <Pill tone="warn">{alarms} alarm{alarms === 1 ? "" : "s"}</Pill>}
          {d.remote === false && <Pill tone="idle" dot={false}>view only</Pill>}
          <ChevronRight className="size-4 text-ink-3 transition-transform group-hover:translate-x-0.5" />
        </span>
      </button>
    </li>
  );
}

function JoinPanel() {
  const adoption = useStore((s) => s.adoption);
  const server = useStore((s) => s.server);
  const now = useNow(1000);
  if (!adoption) return null;
  const url = server?.ws_url ?? `${location.protocol === "https:" ? "wss" : "ws"}://${location.host}/ws/plc`;
  const mode = adoption.mode === "timed" ? (adoption.open ? "timed" : "closed") : adoption.mode;
  const setMode = async (m: string) => {
    try {
      const v = await post("/api/adoption", m === "timed" ? { mode: "timed", minutes: 15 } : { mode: m });
      useStore.getState().setAdoption(v);
    } catch (e: any) {
      toast.error("Couldn't change that", { description: e.message });
    }
  };
  const rotate = async () => {
    if (!(await confirmAction({ title: "Replace the join key?", body: "Computers that haven't been approved yet need the new key. Approved computers keep working: they use their own tokens.", confirm: "Replace key" }))) return;
    const v = await post("/api/adoption/rotate");
    useStore.getState().setAdoption(v);
    toast.success("New join key ready");
  };
  const left = adoption.until ? Math.max(0, adoption.until - now) : 0;
  return (
    <Panel title="Connect a computer" sub="With the join key, a computer asks to join and waits here for your approval.">
      <div className="grid grid-cols-1 gap-4">
        <div>
          <Label>New computers can join</Label>
          <Segmented value={mode} onChange={setMode} label="Joining"
            options={[{ value: "open", label: <span className="inline-flex items-center gap-1.5"><DoorOpen className="size-3.5" />Always</span> },
              { value: "timed", label: "15 min" },
              { value: "closed", label: <span className="inline-flex items-center gap-1.5"><DoorClosed className="size-3.5" />Never</span> }]} />
          <p className="mt-1.5 text-[13px] text-ink-2">
            {adoption.open ? (adoption.mode === "timed" ? `Open for ${Math.floor(left / 60)}:${String(Math.floor(left % 60)).padStart(2, "0")} more.` : "Open: anyone with the key can ask.") : "Closed: computers with the key are turned away."}
          </p>
        </div>
        <div>
          <Label hint="shared, for joining only">Join key</Label>
          <div className="flex gap-2">
            <div className="min-w-0 flex-1"><CopyField value={adoption.join_key} secret label="Join key" /></div>
            <Button variant="ghost" icon={<RotateCw className="size-4" />} aria-label="Replace join key" onClick={rotate} />
          </div>
        </div>
        <Snippet url={url} token={adoption.join_key} />
      </div>
    </Panel>
  );
}

const ROLES = [
  { value: "chem-plc", label: "Chemical plant PLC" },
  { value: "fusion-plc", label: "Fusion reactor PLC" },
  { value: "celestial", label: "Celestial station" },
  { value: "item-farm", label: "Item farm PLC" },
  { value: "custom", label: "Something else" },
];

function AddDeviceDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (o: boolean) => void }) {
  const [name, setName] = useState("");
  const [role, setRole] = useState("chem-plc");
  const [custom, setCustom] = useState("");
  const [notes, setNotes] = useState("");
  const [busy, setBusy] = useState(false);
  const [made, setMade] = useState<{ device: Device; token: string; ws_url: string } | null>(null);
  useEffect(() => {
    if (open) {
      setMade(null);
      setName("");
      setNotes("");
      setCustom("");
    }
  }, [open]);
  const realRole = role === "custom" ? custom.trim().toLowerCase().replace(/[^a-z0-9_-]+/g, "-") || "custom" : role;
  const create = async () => {
    setBusy(true);
    try {
      setMade(await post("/api/devices", { name: name.trim() || ROLES.find((r) => r.value === role)?.label, role: realRole, notes }));
    } catch (e: any) {
      toast.error("Couldn't add it", { description: e.message });
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog open={open} onOpenChange={onOpenChange} wide={!!made}
      title={made ? `${made.device.name} is ready` : "Add a device"}
      description={made ? "Give the computer this token. It's shown only now; you can replace it later." : "Creates the device with its own token, for computers you set up by hand."}
      footer={made ? (
        <>
          <Link to={`/devices/${made.device.id}`} onClick={() => onOpenChange(false)}><Button>Open the device</Button></Link>
          <Button variant="primary" onClick={() => onOpenChange(false)}>Done</Button>
        </>
      ) : (
        <>
          <Button variant="ghost" onClick={() => onOpenChange(false)}>Cancel</Button>
          <Button variant="primary" icon={<KeyRound className="size-4" />} busy={busy} onClick={create}>Create token</Button>
        </>
      )}>
      {made ? (
        <div className="grid grid-cols-1 gap-4">
          <CopyField value={made.token} secret label="Device token" />
          <Snippet url={made.ws_url} token={made.token} role={made.device.role} />
        </div>
      ) : (
        <div className="grid gap-4">
          <div>
            <Label htmlFor="ad-role">Type</Label>
            <Select id="ad-role" value={role} onChange={(e) => setRole(e.target.value)}>
              {ROLES.map((r) => <option key={r.value} value={r.value}>{r.label}</option>)}
            </Select>
          </div>
          {role === "custom" && (
            <div>
              <Label htmlFor="ad-custom" hint="what its program calls itself">Role name</Label>
              <Input id="ad-custom" value={custom} onChange={(e) => setCustom(e.target.value)} placeholder="pump-station" />
            </div>
          )}
          <div>
            <Label htmlFor="ad-name">Name</Label>
            <Input id="ad-name" value={name} onChange={(e) => setName(e.target.value)} placeholder={ROLES.find((r) => r.value === role)?.label} maxLength={60} />
          </div>
          <div>
            <Label htmlFor="ad-notes" hint="optional">Notes</Label>
            <Textarea id="ad-notes" value={notes} onChange={(e) => setNotes(e.target.value)} maxLength={500} />
          </div>
        </div>
      )}
    </Dialog>
  );
}

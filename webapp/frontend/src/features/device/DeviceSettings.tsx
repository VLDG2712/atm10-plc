import { useQueryClient } from "@tanstack/react-query";
import { CheckCircle2, CircleAlert, Download, KeyRound, RefreshCcw } from "lucide-react";
import { useEffect, useState } from "react";
import { useNavigate } from "react-router";
import { toast } from "sonner";
import { del, patch, post } from "../../lib/api";
import { useCommands } from "../../lib/commands";
import { ago, dateTime, shortSha } from "../../lib/format";
import { isAdmin, useStore } from "../../lib/store";
import type { Device } from "../../lib/types";
import { cx, roleLabel } from "../../lib/util";
import { Button } from "../../ui/Button";
import { Dialog, HoldButton } from "../../ui/Dialog";
import { CopyField, Input, Label, Select, Switch, Textarea, Tip } from "../../ui/Field";
import { Panel } from "../../ui/Panel";
import { Pill } from "../../ui/Pill";
import { ICONS } from "../plant/DeviceTile";
import { Snippet } from "../devices/Snippet";

const COLORS = ["", "#2a7766", "#3767ad", "#a86a0c", "#bf3a32", "#8a55c4", "#c0527a", "#5f7f2f", "#6b7785"];

export function DeviceSettings({ dev }: { dev: Device }) {
  const me = useStore((s) => s.me);
  const admin = isAdmin(me);
  return (
    <div className="grid gap-5 lg:grid-cols-2">
      {admin && <General dev={dev} />}
      <Connection dev={dev} admin={admin} />
      <Software dev={dev} admin={admin} />
      {admin && <Remove dev={dev} />}
    </div>
  );
}

function General({ dev }: { dev: Device }) {
  const [name, setName] = useState(dev.name);
  const [notes, setNotes] = useState(dev.notes);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    setName(dev.name);
    setNotes(dev.notes);
  }, [dev.name, dev.notes]);
  const save = async (changes: Record<string, unknown>, msg = "Saved") => {
    setBusy(true);
    try {
      await patch(`/api/devices/${dev.id}`, changes);
      toast.success(msg);
    } catch (e: any) {
      toast.error("Couldn't save", { description: e.message });
    } finally {
      setBusy(false);
    }
  };
  const dirty = name.trim() !== dev.name || notes !== dev.notes;
  return (
    <Panel title="Name and look">
      <div className="grid gap-4">
        <div>
          <Label htmlFor="dname" hint="also shown on the computer">Name</Label>
          <Input id="dname" value={name} maxLength={60} onChange={(e) => setName(e.target.value)} />
        </div>
        <div>
          <Label>Icon</Label>
          <div className="flex flex-wrap gap-1.5">
            {Object.entries(ICONS).map(([k, icon]) => (
              <button key={k} onClick={() => save({ icon: k }, "Icon changed")} aria-label={k}
                className={cx("grid size-9 place-items-center rounded-[10px] border [&>svg]:size-[18px]",
                  (dev.icon ?? dev.schema?.icon) === k ? "border-accent bg-accent-soft text-accent" : "border-rule text-ink-2 hover:text-ink")}>
                {icon}
              </button>
            ))}
          </div>
        </div>
        <div>
          <Label>Colour</Label>
          <div className="flex flex-wrap gap-2">
            {COLORS.map((c) => (
              <button key={c || "none"} onClick={() => save({ color: c }, "Colour changed")} aria-label={c || "No colour"}
                className={cx("size-8 rounded-full border-2 transition-transform hover:scale-105", (dev.color ?? "") === c ? "border-ink" : "border-transparent")}
                style={{ background: c || "var(--slab-2)" }} />
            ))}
          </div>
        </div>
        <div>
          <Label htmlFor="dnotes" hint="only here">Notes</Label>
          <Textarea id="dnotes" value={notes} maxLength={500} onChange={(e) => setNotes(e.target.value)} placeholder="Where it is, what it's wired to…" />
        </div>
        <Switch checked={dev.offline_alarm} onChange={(v) => save({ offline_alarm: v }, v ? "Offline alarm on" : "Offline alarm off")}
          label="Alarm when it goes offline" hint="Turn off for computers that are often in unloaded chunks." />
        <div className="flex justify-end">
          <Button variant="primary" disabled={!dirty || !name.trim()} busy={busy} onClick={() => save({ name: name.trim(), notes })}>Save changes</Button>
        </div>
      </div>
    </Panel>
  );
}

function Row({ k, children }: { k: string; children: React.ReactNode }) {
  return (
    <div className="flex items-baseline justify-between gap-4 border-b border-rule py-2 last:border-0">
      <span className="shrink-0 text-[13.5px] text-ink-2">{k}</span>
      <span className="min-w-0 text-right text-[14px]">{children}</span>
    </div>
  );
}

function Connection({ dev, admin }: { dev: Device; admin: boolean }) {
  const [token, setToken] = useState<{ token: string; ws_url: string; delivered: boolean } | null>(null);
  const [busy, setBusy] = useState(false);
  const rotate = async () => {
    setBusy(true);
    try {
      setToken(await post(`/api/devices/${dev.id}/token`));
    } catch (e: any) {
      toast.error("Couldn't replace the token", { description: e.message });
    } finally {
      setBusy(false);
    }
  };
  return (
    <Panel title="Connection">
      <Row k="Status">{dev.online ? <Pill tone="ok">Online</Pill> : dev.connected ? <Pill tone="warn">Connected, no data</Pill> : <Pill tone="off">Offline</Pill>}</Row>
      <Row k="Type">{roleLabel(dev.role)}</Row>
      <Row k="Protocol">{dev.proto === 1 ? "v1 (classic web-hmi link)" : dev.proto === 2 ? "v2" : "–"}</Row>
      {dev.cid != null && <Row k="Computer">#{dev.cid}{dev.label ? ` "${dev.label}"` : ""}</Row>}
      {dev.iid && <Row k="Install id">{dev.iid}…</Row>}
      <Row k="Connected">{dev.connected_at ? ago(dev.connected_at) : "not now"}</Row>
      <Row k="Last seen">{ago(dev.last_seen)}</Row>
      {admin && dev.last_ip && <Row k="From">{dev.last_ip}</Row>}
      <Row k="Web control">{dev.remote === false ? "off on the computer" : dev.remote ? "allowed" : "–"}</Row>
      <Row k="Token">{dev.legacy ? "PLC_TOKEN from .env" : <code className="font-mono text-[13px]">{dev.token_hint ?? "–"}</code>}</Row>
      {admin && !dev.legacy && (
        <div className="mt-3 flex items-center justify-between gap-3">
          <span className="text-[13px] text-ink-2">
            {dev.online && dev.proto === 2 ? "The online computer gets the new token right away." : "The computer has to be set up again with the new token."}
          </span>
          <Button icon={<KeyRound className="size-4" />} busy={busy} onClick={rotate}>Replace token</Button>
        </div>
      )}
      <Dialog open={!!token} onOpenChange={(o) => !o && setToken(null)} title="New token" wide
        description={token?.delivered ? "The computer received it and keeps working. Keep this copy only if you need it." : "Copy it now: it isn't shown again."}
        footer={<Button variant="primary" onClick={() => setToken(null)}>Done</Button>}>
        {token && (
          <div className="grid grid-cols-1 gap-4">
            <CopyField value={token.token} secret label="Token" />
            {!token.delivered && <Snippet url={token.ws_url} token={token.token} role={dev.role} />}
          </div>
        )}
      </Dialog>
    </Panel>
  );
}

function Software({ dev, admin }: { dev: Device; admin: boolean }) {
  const { run, why, isBusy } = useCommands(dev);
  const server = useStore((s) => s.server);
  const refs = server?.update_refs ?? ["main"];
  const [ref, setRef] = useState(dev.fw.ref ?? refs[0]);
  const qc = useQueryClient();
  const fw = dev.fw ?? {};
  const upd = dev.update;
  const last = fw.last_update;
  return (
    <Panel title="Software">
      <Row k="Installed from">{fw.ref ? <span><b>{fw.ref}</b> at <code className="font-mono text-[13px]">{shortSha(fw.sha)}</code></span> : "unknown (installed by hand)"}</Row>
      {fw.installed && <Row k="Installed">{dateTime(fw.installed / 1000)}</Row>}
      <Row k="Web link library">{fw.lib ?? (dev.proto === 1 ? "classic weblink" : "–")}</Row>
      <Row k="Newest">
        {upd ? (
          upd.behind === 0 ? <span className="inline-flex items-center gap-1 text-accent"><CheckCircle2 className="size-4" /> up to date</span> :
            <span className="inline-flex items-center gap-1 text-warn"><CircleAlert className="size-4" /> {upd.behind != null ? `${upd.behind} commit${upd.behind === 1 ? "" : "s"} behind` : "a newer commit exists"} ({shortSha(upd.latest)})</span>
        ) : <span className="text-ink-3">not checked</span>}
      </Row>
      {last && <Row k="Last remote update">{last.ok ? "worked" : `failed: ${last.err ?? "see the computer"}`}, {dateTime(last.t / 1000)}</Row>}
      {admin && dev.caps.includes("update") && (
        <div className="mt-4 grid gap-3 rounded-[12px] bg-slab-2 p-3">
          <div className="text-[13.5px] text-ink-2">
            Switches the outputs to their safe state, runs <code className="font-mono text-[12.5px]">install {dev.role} --ref {ref}</code> on the computer (config files are kept) and reboots it.
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {refs.length > 1 && (
              <Select value={ref} onChange={(e) => setRef(e.target.value)} className="h-9 w-auto">
                {refs.map((r) => <option key={r} value={r}>{r}</option>)}
              </Select>
            )}
            <Tip content={why("sys.update")}>
              <span><HoldButton variant="primary" label={`Update from ${ref}`} disabled={!!why("sys.update") || isBusy("sys.update")}
                onConfirm={() => run("sys.update", { ref }, { skipConfirm: true })} /></span>
            </Tip>
            <Tip content={why("sys.reboot")}>
              <span><Button icon={<RefreshCcw className="size-4" />} disabled={!!why("sys.reboot")} onClick={() => run("sys.reboot")}>Reboot</Button></span>
            </Tip>
          </div>
        </div>
      )}
      {admin && (
        <div className="mt-3 flex justify-end">
          <Button size="sm" variant="ghost" icon={<Download className="size-4" />}
            onClick={() => post("/api/system/check-updates").then(() => { qc.invalidateQueries(); toast.success("Checked GitHub for updates"); }).catch((e) => toast.error(e.message))}>
            Check for updates
          </Button>
        </div>
      )}
    </Panel>
  );
}

function Remove({ dev }: { dev: Device }) {
  const [purge, setPurge] = useState(false);
  const nav = useNavigate();
  return (
    <Panel title="Remove this device" className="border-[color-mix(in_oklab,var(--crit),transparent_70%)]">
      <p className="text-[14px] text-ink-2">
        Its token stops working at once. If the computer is still running with the join key, it asks to join again; reject it there to keep it out.
        {dev.legacy && " Remove PLC_TOKEN from .env too, or the legacy PLC comes back."}
      </p>
      <div className="mt-3"><Switch checked={purge} onChange={setPurge} label="Also delete its history and event log" /></div>
      <div className="mt-4 flex justify-end">
        <HoldButton label="Remove device" onConfirm={async () => {
          try {
            await del(`/api/devices/${dev.id}?purge=${purge ? 1 : 0}`);
            toast.success(`${dev.name} removed`);
            nav("/devices");
          } catch (e: any) {
            toast.error("Couldn't remove it", { description: e.message });
          }
        }} />
      </div>
    </Panel>
  );
}

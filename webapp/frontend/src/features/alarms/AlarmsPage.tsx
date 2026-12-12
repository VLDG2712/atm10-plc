import { useInfiniteQuery, useQuery, useQueryClient } from "@tanstack/react-query";
import { useShallow } from "zustand/react/shallow";
import { BellOff, CheckCheck, Plus, Trash2 } from "lucide-react";
import { useState } from "react";
import { useSearchParams } from "react-router";
import { toast } from "sonner";
import { usePageTitle } from "../../app/Shell";
import { del, get, patch, post, put } from "../../lib/api";
import { clock, dateTime, plural } from "../../lib/format";
import { canOperate, isAdmin, sortedDevices, useStore } from "../../lib/store";
import type { AlarmDef, Sev } from "../../lib/types";
import { cx } from "../../lib/util";
import { Button } from "../../ui/Button";
import { Dialog } from "../../ui/Dialog";
import { Input, Label, Select, Switch } from "../../ui/Field";
import { Panel } from "../../ui/Panel";
import { Pill, SEV_LABEL, SEV_TONE } from "../../ui/Pill";
import { Tabs } from "../../ui/Tabs";
import { ack, AlarmList } from "./AlarmList";

type Tab = "active" | "shelved" | "history" | "rules";

function alarmSummary(c: { critical: number; warning: number; info: number; unacked: number }) {
  const parts = [c.critical && plural(c.critical, "critical", "critical"), c.warning && plural(c.warning, "warning"), c.info && plural(c.info, "notice")].filter(Boolean) as string[];
  const active = parts.length ? `${parts.join(", ")} active.` : "Nothing active.";
  return c.unacked ? `${active} ${plural(c.unacked, "alarm")} waiting for acknowledgement.` : active;
}

export function AlarmsPage() {
  usePageTitle("Alarms");
  const counts = useStore((s) => s.counts);
  const me = useStore((s) => s.me);
  const [sp, setSp] = useSearchParams();
  const tab = (sp.get("tab") as Tab) || "active";
  const setTab = (t: Tab) => setSp(t === "active" ? {} : { tab: t }, { replace: true });
  const total = counts.critical + counts.warning + counts.info;
  return (
    <div className="flex flex-col gap-5">
      <div className="flex flex-wrap items-end gap-3">
        <div className="min-w-0 flex-1">
          <h1 className="text-[30px] font-semibold leading-tight">Alarms</h1>
          <p className="text-[15px] text-ink-2">
            {alarmSummary(counts)}
          </p>
        </div>
        {canOperate(me) && counts.unacked > 0 && (
          <Button variant="primary" icon={<CheckCheck className="size-4" />} onClick={() => ack(null)}>Acknowledge all</Button>
        )}
      </div>
      <Tabs<Tab> value={tab} onChange={setTab} tabs={[
        { value: "active", label: "Active", badge: total ? <span className="rounded-full bg-slab-2 px-1.5 text-[12px]">{total}</span> : undefined },
        { value: "shelved", label: "Shelved", badge: counts.shelved ? <span className="rounded-full bg-slab-2 px-1.5 text-[12px]">{counts.shelved}</span> : undefined },
        { value: "history", label: "History" },
        { value: "rules", label: "Rules" },
      ]} />
      {tab === "active" && <Panel bodyClass="p-0"><AlarmList /></Panel>}
      {tab === "shelved" && <Panel bodyClass="p-0"><AlarmList filter={(a) => a.shelved} /></Panel>}
      {tab === "history" && <History />}
      {tab === "rules" && <Rules admin={isAdmin(me)} />}
    </div>
  );
}

const EVENT_TEXT: Record<string, string> = { raised: "raised", cleared: "cleared", acknowledged: "acknowledged" };

function History() {
  const q = useInfiniteQuery({
    queryKey: ["alarm-history"],
    initialPageParam: 0 as number,
    queryFn: ({ pageParam }) => get<any[]>(`/api/alarms/history?limit=100${pageParam ? `&before=${pageParam}` : ""}`),
    getNextPageParam: (last) => (last.length === 100 ? last[last.length - 1].ts : undefined),
    refetchInterval: 15_000,
  });
  const rows = q.data?.pages.flat() ?? [];
  return (
    <Panel bodyClass="p-0">
      <ol>
        {rows.map((r) => (
          <li key={r.id} className="grid grid-cols-[72px_minmax(0,1fr)] gap-x-3 border-b border-rule px-4 py-2 text-[14px] last:border-0 sm:grid-cols-[120px_96px_minmax(0,1fr)_auto]">
            <span className="tnum text-[13px] text-ink-3">{dateTime(r.ts)}</span>
            <span className="hidden sm:block"><Pill tone={r.event === "raised" ? SEV_TONE[r.sev] : "idle"}>{EVENT_TEXT[r.event] ?? r.event}</Pill></span>
            <span className="min-w-0"><span className="font-medium">{r.text}</span> <span className="text-ink-2">{r.device_name}</span></span>
            <span className="hidden text-[13px] text-ink-2 sm:block">{r.user ?? ""}</span>
          </li>
        ))}
        {!rows.length && !q.isLoading && <li className="px-4 py-8 text-center text-ink-2">No alarm history yet.</li>}
      </ol>
      {q.hasNextPage && <div className="border-t border-rule p-2 text-center"><Button size="sm" variant="ghost" busy={q.isFetchingNextPage} onClick={() => q.fetchNextPage()}>Older</Button></div>}
    </Panel>
  );
}

function condText(r: AlarmDef): string {
  const v = typeof r.value === "number" && r.value <= 1 && r.path.includes("level") ? `${Math.round(r.value * 100)} %` : Array.isArray(r.value) ? r.value.join(" or ") : String(r.value ?? "");
  const op: Record<string, string> = { truthy: "is set", falsy: "is not set", eq: `is ${v}`, ne: `is not ${v}`, lt: `below ${v}`, le: `at most ${v}`, gt: `above ${v}`, ge: `at least ${v}`, in: `is ${v}` };
  return `${r.each ? `any of ${r.each}: ` : ""}${r.path} ${op[r.op] ?? r.op}${r.delay ? ` for ${r.delay} s` : ""}`;
}

function Rules({ admin }: { admin: boolean }) {
  const q = useQuery({ queryKey: ["alarm-rules"], queryFn: () => get<{ defs: any[]; custom: any[] }>("/api/alarm-rules") });
  const qc = useQueryClient();
  const [adding, setAdding] = useState(false);
  const refresh = () => qc.invalidateQueries({ queryKey: ["alarm-rules"] });
  const override = async (rule_key: string, disabled: boolean, sev: string | null) => {
    await put("/api/alarm-overrides", { rule_key, disabled, sev });
    refresh();
  };
  return (
    <div className="grid gap-5">
      <p className="max-w-[80ch] text-[14px] text-ink-2">
        Each PLC brings its own alarm conditions (written next to its code, in <code className="font-mono text-[12.5px]">webschema.lua</code>). You can switch them off or change how loud they are here, and add your own on any recorded value.
      </p>
      {q.data?.defs.map((d) => (
        <Panel key={d.device_id} title={d.device_name} bodyClass="p-0">
          <ul>
            {d.rules.map((r: any) => (
              <li key={r.rule_key} className={cx("flex flex-wrap items-center gap-x-4 gap-y-2 border-b border-rule px-4 py-2.5 last:border-0", r.disabled && "opacity-55")}>
                <div className="min-w-0 flex-1">
                  <div className="text-[14.5px] font-medium">{r.text.replace(/\{[^}]+\}/g, "…")}</div>
                  <div className="text-[12.5px] text-ink-3">{condText(r)}</div>
                </div>
                {admin ? (
                  <>
                    <Select value={r.sev_override ?? r.sev} className="h-8 w-auto text-[13px]" onChange={(e) => override(r.rule_key, r.disabled, e.target.value === r.sev ? null : e.target.value)}>
                      {(["critical", "warning", "info"] as Sev[]).map((s) => <option key={s} value={s}>{SEV_LABEL[s]}</option>)}
                    </Select>
                    <Switch checked={!r.disabled} onChange={(on) => override(r.rule_key, !on, r.sev_override)} />
                  </>
                ) : (
                  <Pill tone={SEV_TONE[r.sev_override ?? r.sev]}>{SEV_LABEL[r.sev_override ?? r.sev]}</Pill>
                )}
              </li>
            ))}
            {!d.rules.length && <li className="px-4 py-3 text-[13.5px] text-ink-2">This device defines no alarms.</li>}
          </ul>
        </Panel>
      ))}
      <Panel title="Your own rules" sub="On any value in Trends" actions={admin ? <Button size="sm" icon={<Plus className="size-4" />} onClick={() => setAdding(true)}>Add rule</Button> : undefined} bodyClass="p-0">
        <ul>
          {q.data?.custom.map((r) => (
            <li key={r.id} className={cx("flex items-center gap-3 border-b border-rule px-4 py-2.5 last:border-0", !r.enabled && "opacity-55")}>
              <Pill tone={SEV_TONE[r.sev]}>{SEV_LABEL[r.sev]}</Pill>
              <div className="min-w-0 flex-1">
                <div className="text-[14.5px] font-medium">{r.text}</div>
                <div className="text-[12.5px] text-ink-3">{r.metric} {r.op} {r.value}{r.delay ? ` for ${r.delay} s` : ""}, added by {r.created_by} {clock(r.created_at, false)}</div>
              </div>
              {admin && (
                <>
                  <Switch checked={!!r.enabled} onChange={(on) => patch(`/api/alarm-rules/${r.id}`, { enabled: on }).then(refresh)} />
                  <Button size="sm" variant="ghost" aria-label="Delete rule" icon={<Trash2 className="size-4" />} onClick={() => del(`/api/alarm-rules/${r.id}`).then(refresh)} />
                </>
              )}
            </li>
          ))}
          {!q.data?.custom.length && <li className="flex items-center gap-2 px-4 py-4 text-[13.5px] text-ink-2"><BellOff className="size-4" /> No rules of your own yet.</li>}
        </ul>
      </Panel>
      <AddRule open={adding} onOpenChange={setAdding} onDone={refresh} />
    </div>
  );
}

function AddRule({ open, onOpenChange, onDone }: { open: boolean; onOpenChange: (o: boolean) => void; onDone: () => void }) {
  const devices = useStore(useShallow((s) => sortedDevices(s.devices)));
  const [dev, setDev] = useState("");
  const [metric, setMetric] = useState("");
  const [op, setOp] = useState("lt");
  const [value, setValue] = useState("");
  const [delay, setDelay] = useState("30");
  const [sev, setSev] = useState<Sev>("warning");
  const [text, setText] = useState("");
  const d = devices.find((x) => x.id === dev) ?? devices[0];
  const metrics = Object.entries(d?.schema?.metrics ?? {});
  const meta = d?.schema?.metrics?.[metric] ?? metrics[0]?.[1];
  const key = metric || metrics[0]?.[0] || "";
  const scale = meta?.scale ?? 1;
  const save = async () => {
    const v = Number(value);
    if (!d || !key || Number.isNaN(v)) return toast.error("Pick a value and a number");
    try {
      await post("/api/alarm-rules", {
        device_id: d.id, metric: key, op, value: v / scale, delay: Number(delay) || 0, sev,
        text: text.trim() || `${meta?.label ?? key} ${op === "lt" || op === "le" ? "below" : "above"} ${value}${meta?.unit ? ` ${meta.unit}` : ""}`,
      });
      toast.success("Rule added");
      onDone();
      onOpenChange(false);
    } catch (e: any) {
      toast.error("Couldn't add it", { description: e.message });
    }
  };
  return (
    <Dialog open={open} onOpenChange={onOpenChange} title="Add an alarm rule" description="Raised when a recorded value crosses a limit."
      footer={<><Button variant="ghost" onClick={() => onOpenChange(false)}>Cancel</Button><Button variant="primary" onClick={save}>Add rule</Button></>}>
      <div className="grid gap-3">
        <div><Label>Device</Label><Select value={d?.id ?? ""} onChange={(e) => { setDev(e.target.value); setMetric(""); }}>{devices.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}</Select></div>
        <div><Label>Value</Label><Select value={key} onChange={(e) => setMetric(e.target.value)}>{metrics.map(([k, m]) => <option key={k} value={k}>{m.label ?? k}{m.group ? ` (${m.group})` : ""}</option>)}</Select></div>
        <div className="grid grid-cols-[auto_1fr] gap-2">
          <div><Label>When it is</Label><Select value={op} onChange={(e) => setOp(e.target.value)} className="w-auto"><option value="lt">below</option><option value="gt">above</option><option value="le">at most</option><option value="ge">at least</option></Select></div>
          <div><Label hint={meta?.unit}>Limit</Label><Input type="number" value={value} onChange={(e) => setValue(e.target.value)} placeholder={meta?.unit === "%" ? "30" : ""} /></div>
        </div>
        <div className="grid grid-cols-2 gap-2">
          <div><Label hint="seconds">For at least</Label><Input type="number" value={delay} onChange={(e) => setDelay(e.target.value)} /></div>
          <div><Label>Severity</Label><Select value={sev} onChange={(e) => setSev(e.target.value as Sev)}>{(["critical", "warning", "info"] as Sev[]).map((s) => <option key={s} value={s}>{SEV_LABEL[s]}</option>)}</Select></div>
        </div>
        <div><Label hint="optional, {value} is replaced">Message</Label><Input value={text} onChange={(e) => setText(e.target.value)} placeholder="Power storage low" /></div>
      </div>
    </Dialog>
  );
}

import { useInfiniteQuery } from "@tanstack/react-query";
import { useShallow } from "zustand/react/shallow";
import { CheckCircle2, CircleX, Clock3, KeyRound, LogIn, Siren, SlidersHorizontal, Terminal, UserCog } from "lucide-react";
import { useState } from "react";
import { usePageTitle } from "../../app/Shell";
import { get } from "../../lib/api";
import { dateTime } from "../../lib/format";
import { useStore } from "../../lib/store";
import type { AuditEntry } from "../../lib/types";
import { cx } from "../../lib/util";
import { Button } from "../../ui/Button";
import { Panel } from "../../ui/Panel";
import { Segmented } from "../../ui/Segmented";
import { DeviceLog } from "../device/DeviceLog";
import { EventFeed } from "./EventFeed";

const KIND_ICON: Record<string, React.ReactNode> = {
  cmd: <Terminal />, login: <LogIn />, device: <KeyRound />, user: <UserCog />, settings: <SlidersHorizontal />, alarm: <Siren />,
};
const KINDS = [
  { value: "", label: "Everything" },
  { value: "cmd", label: "Commands" },
  { value: "device", label: "Devices" },
  { value: "alarm", label: "Alarms" },
  { value: "login", label: "Logins" },
  { value: "settings", label: "Settings" },
];

type Row = AuditEntry & { count?: number; first?: number };

/** Repeated logins from the same person and address read as one line. */
function collapse(rows: AuditEntry[]): Row[] {
  const out: Row[] = [];
  for (const a of rows) {
    const prev = out[out.length - 1];
    if (prev && a.kind === "login" && prev.kind === "login" && prev.action === a.action && prev.username === a.username
      && prev.ip === a.ip && (prev.first ?? prev.ts) - a.ts < 6 * 3600) {
      prev.count = (prev.count ?? 1) + 1;
      prev.first = a.ts;
      continue;
    }
    out.push({ ...a });
  }
  return out;
}

/** What a command was sent with, from the stored detail. */
function argsText(a: AuditEntry): string | null {
  if (a.kind !== "cmd" || !a.detail) return null;
  try {
    const args = (JSON.parse(a.detail) as { args?: Record<string, unknown> }).args ?? {};
    const parts = Object.entries(args).map(([k, v]) => `${k.replace(/_/g, " ")} ${typeof v === "object" ? JSON.stringify(v) : String(v)}`);
    return parts.length ? parts.join(", ") : null;
  } catch {
    return null;
  }
}

/** Who did what from the web, and every PLC's own log. */
export default function EventsPage() {
  usePageTitle("Events");
  const [view, setView] = useState<"audit" | "plc">("audit");
  const [kind, setKind] = useState("");
  const [device, setDevice] = useState<string>("");
  const devices = useStore(useShallow((s) => Object.values(s.devices).filter((d) => d.status === "adopted")));
  const live = useStore((s) => s.audit);
  const q = useInfiniteQuery({
    queryKey: ["audit", kind],
    initialPageParam: 0 as number,
    queryFn: ({ pageParam }) => get<AuditEntry[]>(`/api/audit?limit=80${kind ? `&kind=${kind}` : ""}${pageParam ? `&before=${pageParam}` : ""}`),
    getNextPageParam: (last) => (last.length === 80 ? last[last.length - 1].ts : undefined),
  });
  const stored = q.data?.pages.flat() ?? [];
  const ids = new Set(stored.map((a) => a.id));
  const newest = stored[0]?.ts ?? 0;
  const rows = collapse([...live.filter((a) => !ids.has(a.id) && a.ts > newest && (!kind || a.kind === kind)), ...stored].map((a) => live.find((l) => l.id === a.id) ?? a));
  const dev = devices.find((d) => d.id === device);

  return (
    <div className="flex flex-col gap-5">
      <div className="flex flex-wrap items-end gap-3">
        <div className="min-w-0 flex-1">
          <h1 className="text-[30px] font-semibold leading-tight">Events</h1>
          <p className="text-[15px] text-ink-2">What people did from the web, and what the PLCs logged.</p>
        </div>
        <Segmented value={view} onChange={setView} options={[{ value: "audit", label: "From the web" }, { value: "plc", label: "PLC logs" }]} label="Which events" />
      </div>
      {view === "audit" ? (
        <Panel bodyClass="p-0" title="Audit trail" sub="Every command with its answer from the PLC" actions={
          <select value={kind} onChange={(e) => setKind(e.target.value)} className="h-8 rounded-[9px] border border-rule bg-slab px-2 text-[13px]" aria-label="Filter">
            {KINDS.map((k) => <option key={k.value} value={k.value}>{k.label}</option>)}
          </select>
        }>
          <ol>
            {rows.map((a) => (
              <li key={a.id} className="flex items-start gap-3 border-b border-rule px-4 py-2.5 last:border-0">
                <span className="mt-0.5 text-ink-3 [&>svg]:size-[17px]">{KIND_ICON[a.kind] ?? <Clock3 />}</span>
                <div className="min-w-0 flex-1">
                  <div className="text-[14.5px]">
                    <span className="font-semibold">{a.username ?? "server"}</span>{" "}
                    <span>{a.kind === "cmd" ? `sent "${a.action}"` : a.action}</span>
                    {a.device_name && <span className="text-ink-2"> {a.kind === "cmd" ? "to" : "for"} {a.device_name}</span>}
                    {a.count && a.count > 1 ? <span className="text-ink-2"> {a.count} times since {dateTime(a.first!)}</span> : null}
                  </div>
                  {argsText(a) && <div className="readout text-[13px] text-ink-2">{argsText(a)}</div>}
                  {(a.result || a.ip) && (
                    <div className={cx("text-[13px]", a.ok === 0 ? "text-crit" : "text-ink-2")}>
                      {a.result}{a.ip ? <span className="text-ink-3">{a.result ? "  " : ""}from {a.ip}</span> : null}
                    </div>
                  )}
                </div>
                <span className="flex shrink-0 items-center gap-2 text-[12.5px] text-ink-3">
                  {a.ok === 1 && <CheckCircle2 className="size-4 text-accent" />}
                  {a.ok === 0 && <CircleX className="size-4 text-crit" />}
                  {a.ok === null && a.kind === "cmd" && <Clock3 className="size-4 animate-pulse" />}
                  {dateTime(a.ts)}
                </span>
              </li>
            ))}
            {!rows.length && !q.isLoading && <li className="px-4 py-8 text-center text-ink-2">Nothing yet.</li>}
          </ol>
          {q.hasNextPage && <div className="border-t border-rule p-2 text-center"><Button size="sm" variant="ghost" busy={q.isFetchingNextPage} onClick={() => q.fetchNextPage()}>Older</Button></div>}
        </Panel>
      ) : (
        <div className="grid gap-4">
          <Segmented value={device} onChange={setDevice} label="PLC" options={[{ value: "", label: "All" }, ...devices.map((d) => ({ value: d.id, label: d.name }))]} className="max-w-full overflow-x-auto" />
          {dev ? <DeviceLog dev={dev} tall /> : <Panel bodyClass="p-0" title="All PLCs, live"><EventFeed limit={150} /></Panel>}
        </div>
      )}
    </div>
  );
}

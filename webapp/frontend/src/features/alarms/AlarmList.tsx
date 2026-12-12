import { AnimatePresence, motion } from "motion/react";
import { AlertTriangle, BellOff, Check, Clock, Info, Siren } from "lucide-react";
import { toast } from "sonner";
import { post } from "../../lib/api";
import { ago, clock } from "../../lib/format";
import { canOperate, useStore } from "../../lib/store";
import type { Alarm } from "../../lib/types";
import { cx, useNow } from "../../lib/util";
import { Button } from "../../ui/Button";
import { Menu, MenuItem, MenuLabel } from "../../ui/Field";
import { Empty } from "../../ui/Panel";

const SEV_ICON = { critical: <Siren />, warning: <AlertTriangle />, info: <Info /> };
const SEV_TEXT = { critical: "text-crit", warning: "text-warn", info: "text-info" };
const SEV_BAR = { critical: "bg-crit", warning: "bg-warn", info: "bg-info" };

export function alarmStateText(a: Alarm): string {
  if (a.shelved) return `Shelved until ${clock(a.shelved_until ?? 0, false)}${a.shelved_by ? ` by ${a.shelved_by}` : ""}`;
  if (a.active && !a.acked) return "Active, not acknowledged";
  if (a.active) return `Active, acknowledged${a.acked_by ? ` by ${a.acked_by}` : ""}`;
  return "Cleared, waiting for acknowledgement";
}

export async function ack(keys: string[] | null) {
  try {
    const r = await post<{ acked: number }>("/api/alarms/ack", keys ? { keys } : { all: true });
    if (r.acked) toast.success(`Acknowledged ${r.acked} alarm${r.acked === 1 ? "" : "s"}`);
  } catch (e: any) {
    toast.error("Couldn't acknowledge", { description: e.message });
  }
}

async function shelve(key: string, minutes: number | null) {
  try {
    await post("/api/alarms/shelve", { key, minutes });
    toast.success(minutes ? `Shelved for ${minutes >= 60 ? `${minutes / 60} h` : `${minutes} min`}` : "Back in the alarm list");
  } catch (e: any) {
    toast.error("Couldn't shelve", { description: e.message });
  }
}

export function AlarmRow({ a, compact }: { a: Alarm; compact?: boolean }) {
  const me = useStore((s) => s.me);
  useNow(15000);
  const op = canOperate(me);
  return (
    <motion.li
      layout
      initial={{ opacity: 0, y: -6 }}
      animate={{ opacity: a.shelved ? 0.6 : 1, y: 0 }}
      exit={{ opacity: 0, x: 24 }}
      transition={{ type: "spring", stiffness: 380, damping: 32 }}
      className="relative flex items-start gap-3 border-b border-rule px-4 py-3 last:border-b-0"
    >
      <span className={cx("absolute inset-y-2 left-0 w-[3px] rounded-r", SEV_BAR[a.sev], !a.active && "opacity-40")} />
      <span className={cx("mt-0.5 shrink-0 [&>svg]:size-[18px]", SEV_TEXT[a.sev], a.active && !a.acked && !a.shelved && "blink")}>{SEV_ICON[a.sev]}</span>
      <div className="min-w-0 flex-1">
        <div className={cx("text-[14.5px] leading-snug", !a.acked ? "font-semibold" : "text-ink-2", !a.active && "text-ink-2")}>{a.text}</div>
        <div className="mt-0.5 flex flex-wrap gap-x-3 text-[12.5px] text-ink-2">
          <span>{a.device_name}</span>
          <span title={new Date(a.raised_at * 1000).toLocaleString()}>{ago(a.raised_at)}</span>
          {!compact && <span>{alarmStateText(a)}</span>}
          {a.count > 1 && <span>{a.count} times</span>}
        </div>
      </div>
      {op && (
        <div className="flex shrink-0 items-center gap-1">
          {!a.acked && (
            <Button size="sm" variant={a.active ? "secondary" : "ghost"} icon={<Check className="size-4" />} onClick={() => ack([a.key])}>
              {compact ? "Ack" : "Acknowledge"}
            </Button>
          )}
          {!compact && (
            <Menu trigger={<Button size="sm" variant="ghost" aria-label="Shelve" icon={a.shelved ? <Clock className="size-4" /> : <BellOff className="size-4" />} />}>
              <MenuLabel>Hide this alarm and its notifications for</MenuLabel>
              {[15, 60, 480, 1440].map((m) => (
                <MenuItem key={m} onSelect={() => shelve(a.key, m)}>{m < 60 ? `${m} minutes` : m === 60 ? "1 hour" : `${m / 60} hours`}</MenuItem>
              ))}
              {a.shelved && <MenuItem onSelect={() => shelve(a.key, null)}>Show it again now</MenuItem>}
            </Menu>
          )}
        </div>
      )}
    </motion.li>
  );
}

export function AlarmList({ limit, compact, filter }: { limit?: number; compact?: boolean; filter?: (a: Alarm) => boolean }) {
  const alarms = useStore((s) => s.alarms);
  const shown = alarms.filter((a) => (filter ? filter(a) : !a.shelved)).slice(0, limit ?? 500);
  if (!shown.length) {
    return <Empty icon={<Check className="size-5" />} title="No alarms">Nothing needs your attention.</Empty>;
  }
  return (
    <ul>
      <AnimatePresence initial={false}>
        {shown.map((a) => <AlarmRow key={a.key} a={a} compact={compact} />)}
      </AnimatePresence>
      {limit && alarms.filter((a) => !a.shelved).length > limit && (
        <li className="px-4 py-2.5 text-[13px] text-ink-2">and {alarms.filter((a) => !a.shelved).length - limit} more</li>
      )}
    </ul>
  );
}

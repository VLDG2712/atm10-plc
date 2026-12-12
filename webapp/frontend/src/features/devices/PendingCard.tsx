import { motion } from "motion/react";
import { Check, X } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { post } from "../../lib/api";
import { ago, shortSha } from "../../lib/format";
import { isAdmin, useStore } from "../../lib/store";
import type { Device } from "../../lib/types";
import { roleLabel } from "../../lib/util";
import { Button } from "../../ui/Button";
import { Input } from "../../ui/Field";
import { deviceIcon } from "../plant/DeviceTile";

/** A computer that connected with the join key and waits for an admin. */
export function PendingCard({ d }: { d: Device }) {
  const me = useStore((s) => s.me);
  const replaces = useStore((s) => (d.replaces ? s.devices[d.replaces] : undefined));
  const [name, setName] = useState(replaces?.name ?? d.name);
  const [busy, setBusy] = useState<"adopt" | "reject" | null>(null);
  const act = async (what: "adopt" | "reject") => {
    setBusy(what);
    try {
      if (what === "adopt") {
        await post(`/api/devices/${d.id}/adopt`, { name: name.trim() || undefined });
        toast.success(`${name.trim() || d.name} is in`, { description: d.connected ? "It got its own token and is sending data." : "It gets its token the next time it connects." });
      } else {
        await post(`/api/devices/${d.id}/reject`);
        toast.success("Rejected", { description: "This computer can't join until you delete the rejection." });
      }
    } catch (e: any) {
      toast.error("That didn't work", { description: e.message });
    } finally {
      setBusy(null);
    }
  };
  const nCmds = d.schema?.commands.filter((c) => !c.id.startsWith("sys.")).length ?? 0;
  const nMetrics = Object.keys(d.schema?.metrics ?? {}).length;
  return (
    <motion.div
      layout
      initial={{ opacity: 0, scale: 0.97, y: 10 }}
      animate={{ opacity: 1, scale: 1, y: 0 }}
      exit={{ opacity: 0, scale: 0.97 }}
      transition={{ type: "spring", stiffness: 300, damping: 26 }}
      className="relative overflow-hidden rounded-[16px] border border-[var(--accent-line)] bg-slab p-4 shadow-panel"
    >
      <span className="absolute inset-x-0 top-0 h-[3px] bg-[linear-gradient(90deg,var(--accent),transparent)]" />
      <div className="flex items-start gap-3">
        <span className="grid size-11 shrink-0 place-items-center rounded-[12px] bg-accent-soft text-accent [&>svg]:size-5">{deviceIcon(d)}</span>
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-[16px] font-semibold">{d.schema?.title || roleLabel(d.role)}</span>
            <span className="inline-flex items-center gap-1.5 text-[12.5px] text-ink-2">
              <span className={d.connected ? "size-2 rounded-full bg-accent" : "size-2 rounded-full shadow-[inset_0_0_0_1.5px_var(--ink-3)]"} />
              {d.connected ? "waiting now" : `last asked ${ago(d.last_seen)}`}
            </span>
          </div>
          <div className="mt-1 flex flex-wrap gap-x-4 gap-y-0.5 text-[13px] text-ink-2">
            {d.cid != null && <span>Computer #{d.cid}</span>}
            {d.label && <span>Label "{d.label}"</span>}
            {d.iid && <span>Install id {d.iid}</span>}
            {d.fw.ref && <span>Code {d.fw.ref}@{shortSha(d.fw.sha)}</span>}
            <span>{nMetrics} values, {nCmds} commands</span>
          </div>
          {replaces && (
            <p className="mt-2 rounded-[10px] bg-info-soft px-3 py-2 text-[13px] text-info">
              This is <b>{replaces.name}</b> asking again (it lost its token). Approving gives it a new token and keeps its history.
            </p>
          )}
        </div>
      </div>
      {isAdmin(me) ? (
        <div className="mt-4 flex flex-wrap items-center gap-2">
          {!replaces && (
            <Input value={name} onChange={(e) => setName(e.target.value)} maxLength={60} className="h-9 min-w-[180px] flex-1" aria-label="Name for this device" />
          )}
          <div className="ml-auto flex gap-2">
            <Button variant="ghost" icon={<X className="size-4" />} busy={busy === "reject"} onClick={() => act("reject")}>Reject</Button>
            <Button variant="primary" icon={<Check className="size-4" />} busy={busy === "adopt"} onClick={() => act("adopt")}>Approve</Button>
          </div>
        </div>
      ) : (
        <p className="mt-3 text-[13px] text-ink-2">An admin has to approve it.</p>
      )}
    </motion.div>
  );
}

import { useCallback, useState } from "react";
import { toast } from "sonner";
import { confirmAction } from "../ui/Dialog";
import { post } from "./api";
import { useStore } from "./store";
import type { CommandSpec, Device, Role } from "./types";

const RANK: Record<Role, number> = { viewer: 0, operator: 1, admin: 2 };

/** Why a command can't be sent right now (null = it can). */
export function blocked(device: Device | undefined, spec: CommandSpec | undefined, role: Role | undefined): string | null {
  if (!device) return "Unknown device";
  if (!spec) return "This device doesn't offer that command";
  if (!role || role === "viewer") return "Your account can watch but not control";
  if (RANK[role] < RANK[spec.role]) return `Needs the ${spec.role} role`;
  if (!device.online) return `${device.name} is offline`;
  if (device.remote === false && spec.id !== "sys.identify")
    return "Web control is switched off on the computer itself (W key or its SETTINGS page)";
  return null;
}

function needsConfirm(spec: CommandSpec, args?: Record<string, unknown>): boolean {
  if (!spec.confirm) return false;
  if (!spec.confirm_when) return true;
  return Object.entries(spec.confirm_when).every(([k, v]) => args?.[k] === v);
}

export function useCommands(device: Device | undefined) {
  const role = useStore((s) => s.me?.role);
  const [busy, setBusy] = useState<string | null>(null);

  const spec = useCallback((id: string) => device?.schema?.commands.find((c) => c.id === id), [device?.schema]);
  const why = useCallback((id: string) => blocked(device, spec(id), role), [device, spec, role]);

  const run = useCallback(
    async (id: string, args?: Record<string, unknown>, opts: { skipConfirm?: boolean; quiet?: boolean } = {}): Promise<boolean> => {
      const s = spec(id);
      const reason = blocked(device, s, role);
      if (reason || !s || !device) {
        toast.error(reason ?? "Not possible");
        return false;
      }
      if (!opts.skipConfirm && (needsConfirm(s, args) || s.danger)) {
        const ok = await confirmAction({
          title: `${s.label}: ${device.name}`,
          body: s.confirm ?? "Are you sure?",
          confirm: s.label,
          danger: s.danger,
        });
        if (!ok) return false;
      }
      const key = `${id}:${JSON.stringify(args ?? {})}`;
      setBusy(key);
      try {
        const r = await post<{ ok: boolean; msg: string }>(`/api/devices/${device.id}/command`, { cmd: id, args: args ?? null });
        if (r.ok) {
          if (!opts.quiet) toast.success(device.name, { description: r.msg || `${s.label}: done` });
        } else {
          toast.error(`${device.name} refused`, { description: r.msg });
        }
        return r.ok;
      } catch (e: any) {
        toast.error(`${s.label} failed`, { description: e?.message });
        return false;
      } finally {
        setBusy(null);
      }
    },
    [device, role, spec],
  );

  const isBusy = (id: string, args?: Record<string, unknown>) => busy === `${id}:${JSON.stringify(args ?? {})}` || (!!busy && busy.startsWith(`${id}:`) && args === undefined);
  return { run, why, spec, busy, isBusy };
}

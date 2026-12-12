import { Command } from "cmdk";
import { useShallow } from "zustand/react/shallow";
import { Dialog as D } from "radix-ui";
import { AnimatePresence, motion } from "motion/react";
import {
  Atom, BellOff, ChartSpline, Cpu, DoorOpen, Factory, FlaskConical, LogOut, Moon, Plus, Radar, ScrollText, Settings2, Siren, Sprout, Sun, Users,
} from "lucide-react";
import { useCallback, useEffect, useState, type ReactNode } from "react";
import { useNavigate } from "react-router";
import { toast } from "sonner";
import { post } from "../lib/api";
import { canOperate, isAdmin, sortedDevices, useStore } from "../lib/store";
import { usePrefs } from "../lib/theme";

export function usePalette() {
  const [isOpen, setOpen] = useState(false);
  useEffect(() => {
    const on = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setOpen((o) => !o);
      }
    };
    window.addEventListener("keydown", on);
    return () => window.removeEventListener("keydown", on);
  }, []);
  return { isOpen, setOpen, open: useCallback(() => setOpen(true), []) };
}

function Item({ icon, children, onSelect, hint, value }: { icon: ReactNode; children: ReactNode; onSelect: () => void; hint?: ReactNode; value?: string }) {
  return (
    <Command.Item
      value={value}
      onSelect={onSelect}
      className="flex h-11 cursor-pointer items-center gap-3 rounded-[10px] px-3 text-[14.5px] text-ink data-[selected=true]:bg-slab-2 [&_svg]:size-[18px] [&_svg]:text-ink-3"
    >
      {icon}
      <span className="flex-1 truncate">{children}</span>
      {hint && <span className="text-[12.5px] text-ink-3">{hint}</span>}
    </Command.Item>
  );
}

const ROLE_ICON: Record<string, ReactNode> = { "chem-plc": <FlaskConical />, "fusion-plc": <Atom />, celestial: <Sun />, "item-farm": <Sprout /> };

export function CommandPalette({ state }: { state: ReturnType<typeof usePalette> }) {
  const nav = useNavigate();
  const me = useStore((s) => s.me);
  const devices = useStore(useShallow((s) => sortedDevices(s.devices)));
  const counts = useStore((s) => s.counts);
  const { resolved, setTheme } = usePrefs();
  const go = (to: string) => {
    state.setOpen(false);
    nav(to);
  };
  const act = (fn: () => void) => {
    state.setOpen(false);
    fn();
  };
  const group = "px-1 pt-2 [&_[cmdk-group-heading]]:px-2 [&_[cmdk-group-heading]]:pb-1 [&_[cmdk-group-heading]]:text-[12px] [&_[cmdk-group-heading]]:text-ink-3";

  return (
    <D.Root open={state.isOpen} onOpenChange={state.setOpen}>
      <AnimatePresence>
        {state.isOpen && (
          <D.Portal forceMount>
            <D.Overlay asChild forceMount>
              <motion.div className="fixed inset-0 z-50 bg-[rgb(10_14_13/0.35)]" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} transition={{ duration: 0.15 }} />
            </D.Overlay>
            <div className="pointer-events-none fixed inset-0 z-50 flex justify-center px-3 pt-[12vh]">
              <D.Content asChild forceMount>
                <motion.div
                  initial={{ opacity: 0, y: -10, scale: 0.98 }}
                  animate={{ opacity: 1, y: 0, scale: 1 }}
                  exit={{ opacity: 0, y: -6, scale: 0.98 }}
                  transition={{ type: "spring", stiffness: 520, damping: 38 }}
                  className="pointer-events-auto h-fit w-full max-w-[560px] overflow-hidden rounded-[18px] border border-rule bg-slab shadow-pop"
                >
                  <D.Title className="sr-only">Search and commands</D.Title>
                  <D.Description className="sr-only">Jump to a page or device, or run an action</D.Description>
                  <Command loop>
                    <Command.Input
                      autoFocus
                      placeholder="Jump to a device or page, or run an action…"
                      className="h-14 w-full border-b border-rule bg-transparent px-5 text-[16px] outline-none placeholder:text-ink-3"
                    />
                    <Command.List className="scroll-thin max-h-[min(60vh,440px)] overflow-y-auto p-1.5">
                      <Command.Empty className="px-4 py-8 text-center text-[14px] text-ink-2">Nothing matches that.</Command.Empty>
                      {devices.length > 0 && (
                        <Command.Group heading="Devices" className={group}>
                          {devices.map((d) => (
                            <Item key={d.id} value={`device ${d.name} ${d.role}`} icon={ROLE_ICON[d.role] ?? <Cpu />} onSelect={() => go(`/devices/${d.id}`)}
                              hint={d.online ? "online" : "offline"}>
                              {d.name}
                            </Item>
                          ))}
                        </Command.Group>
                      )}
                      <Command.Group heading="Pages" className={group}>
                        <Item icon={<Factory />} onSelect={() => go("/")}>Plant</Item>
                        <Item icon={<Cpu />} onSelect={() => go("/devices")}>Devices</Item>
                        <Item icon={<Siren />} onSelect={() => go("/alarms")} hint={counts.unacked ? `${counts.unacked} unacknowledged` : undefined}>Alarms</Item>
                        <Item icon={<ChartSpline />} onSelect={() => go("/trends")}>Trends</Item>
                        <Item icon={<ScrollText />} onSelect={() => go("/events")}>Events</Item>
                        {isAdmin(me) && <Item icon={<Users />} onSelect={() => go("/users")}>Users</Item>}
                        <Item icon={<Settings2 />} onSelect={() => go("/settings")}>Settings</Item>
                      </Command.Group>
                      <Command.Group heading="Actions" className={group}>
                        <Item icon={resolved === "dark" ? <Sun /> : <Moon />} onSelect={() => act(() => setTheme(resolved === "dark" ? "light" : "dark", { x: innerWidth / 2, y: 80 }))}>
                          {resolved === "dark" ? "Switch to light mode" : "Switch to dark mode"}
                        </Item>
                        {canOperate(me) && counts.unacked > 0 && (
                          <Item icon={<BellOff />} onSelect={() => act(() => post("/api/alarms/ack", { all: true }).then((r) => toast.success(`Acknowledged ${r.acked} alarm${r.acked === 1 ? "" : "s"}`)))}>
                            Acknowledge all alarms
                          </Item>
                        )}
                        {isAdmin(me) && <Item icon={<Plus />} onSelect={() => go("/devices?add=1")}>Add a device</Item>}
                        {isAdmin(me) && (
                          <Item icon={<DoorOpen />} onSelect={() => act(() => post("/api/adoption", { mode: "timed", minutes: 15 }).then(() => toast.success("New computers can join for 15 minutes")))}>
                            Let new computers join for 15 minutes
                          </Item>
                        )}
                        {canOperate(me) &&
                          devices.filter((d) => d.online).map((d) => (
                            <Item key={`id-${d.id}`} value={`identify ${d.name}`} icon={<Radar />}
                              onSelect={() => act(() => post(`/api/devices/${d.id}/command`, { cmd: "sys.identify" }).then((r) => r.ok ? toast.success(`${d.name} is showing its banner`) : toast.error(r.msg)))}>
                              Identify {d.name}
                            </Item>
                          ))}
                        <Item icon={<LogOut />} onSelect={() => act(() => post("/api/auth/logout").finally(() => { useStore.getState().setAuth(null); nav("/login"); }))}>
                          Log out
                        </Item>
                      </Command.Group>
                    </Command.List>
                  </Command>
                </motion.div>
              </D.Content>
            </div>
          </D.Portal>
        )}
      </AnimatePresence>
    </D.Root>
  );
}

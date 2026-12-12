import { AnimatePresence, motion } from "motion/react";
import {
  Bell, ChartSpline, ChevronsLeft, ChevronsRight, Cpu, Factory, LogOut, Menu as MenuIcon, Moon, ScrollText, Search,
  Settings2, Siren, Sun, Users, WifiOff,
} from "lucide-react";
import { useEffect, useState, type ReactNode } from "react";
import { NavLink, Outlet, useLocation, useNavigate } from "react-router";
import { Toaster } from "sonner";
import { post } from "../lib/api";
import { stopLive } from "../lib/live";
import { isAdmin, useStore } from "../lib/store";
import { usePrefs } from "../lib/theme";
import { cx, useMedia } from "../lib/util";
import { ConfirmHost, Dialog } from "../ui/Dialog";
import { Menu, MenuItem, MenuLabel, MenuSeparator } from "../ui/Field";
import { Kbd } from "../ui/Panel";
import { Brand } from "./Brand";
import { CommandPalette, usePalette } from "./CommandPalette";
import { load, save } from "../lib/storage";

interface NavItem {
  to: string;
  label: string;
  icon: ReactNode;
  admin?: boolean;
  badge?: () => ReactNode;
}

function AlarmBadge() {
  const counts = useStore((s) => s.counts);
  const n = counts.critical + counts.warning + counts.info;
  if (!n) return null;
  const tone = counts.critical ? "bg-crit text-white" : counts.warning ? "bg-warn text-white dark:text-[#1d1406]" : "bg-info text-white";
  return <span className={cx("ml-auto min-w-5 rounded-full px-1.5 text-center text-[11.5px] font-bold leading-5", tone)}>{n}</span>;
}
function PendingBadge() {
  const n = useStore((s) => Object.values(s.devices).filter((d) => d.status === "pending").length);
  const me = useStore((s) => s.me);
  if (!n || !isAdmin(me)) return null;
  return <span className="ml-auto min-w-5 rounded-full bg-accent px-1.5 text-center text-[11.5px] font-bold leading-5 text-accent-ink">{n}</span>;
}

const NAV: NavItem[] = [
  { to: "/", label: "Plant", icon: <Factory /> },
  { to: "/devices", label: "Devices", icon: <Cpu />, badge: () => <PendingBadge /> },
  { to: "/alarms", label: "Alarms", icon: <Siren />, badge: () => <AlarmBadge /> },
  { to: "/trends", label: "Trends", icon: <ChartSpline /> },
  { to: "/events", label: "Events", icon: <ScrollText /> },
  { to: "/users", label: "Users", icon: <Users />, admin: true },
];

export function usePageTitle(title: string) {
  const unacked = useStore((s) => s.counts.unacked);
  useEffect(() => {
    document.title = `${unacked ? `(${unacked}) ` : ""}${title} – atm10-plc`;
  }, [title, unacked]);
}

export function ThemeToggle({ className }: { className?: string }) {
  const { resolved, setTheme } = usePrefs();
  return (
    <button
      aria-label={resolved === "dark" ? "Switch to light mode" : "Switch to dark mode"}
      title={resolved === "dark" ? "Light mode" : "Dark mode"}
      onClick={(e) => setTheme(resolved === "dark" ? "light" : "dark", { x: e.clientX, y: e.clientY })}
      className={cx("relative grid size-9 place-items-center overflow-hidden rounded-[10px] text-ink-2 hover:bg-slab-2 hover:text-ink", className)}
    >
      <AnimatePresence mode="popLayout" initial={false}>
        <motion.span
          key={resolved}
          initial={{ y: 14, rotate: -40, opacity: 0 }}
          animate={{ y: 0, rotate: 0, opacity: 1 }}
          exit={{ y: -14, rotate: 40, opacity: 0 }}
          transition={{ type: "spring", stiffness: 420, damping: 26 }}
          className="grid place-items-center"
        >
          {resolved === "dark" ? <Moon className="size-[18px]" /> : <Sun className="size-[18px]" />}
        </motion.span>
      </AnimatePresence>
    </button>
  );
}

function ConnChip() {
  const conn = useStore((s) => s.conn);
  const online = useStore((s) => Object.values(s.devices).filter((d) => d.status === "adopted" && d.online).length);
  const total = useStore((s) => Object.values(s.devices).filter((d) => d.status === "adopted").length);
  if (conn !== "live") {
    return (
      <span className="inline-flex h-8 items-center gap-2 rounded-full bg-warn-soft px-3 text-[13px] font-semibold text-warn">
        <WifiOff className="size-3.5" /> {conn === "connecting" ? "Connecting" : "Reconnecting"}
      </span>
    );
  }
  return (
    <span className="inline-flex h-8 items-center gap-2 rounded-full px-3 text-[13px] text-ink-2 shadow-[inset_0_0_0_1px_var(--rule)]" title="Live connection to the server">
      <span className="relative flex size-2">
        <span className="absolute inset-0 animate-ping rounded-full bg-accent opacity-40" />
        <span className="relative size-2 rounded-full bg-accent" />
      </span>
      <span className="tnum">{online} of {total} online</span>
    </span>
  );
}

function AlarmBell() {
  const counts = useStore((s) => s.counts);
  const nav = useNavigate();
  const n = counts.critical + counts.warning + counts.info;
  return (
    <button
      onClick={() => nav("/alarms")}
      aria-label={n ? `${n} active alarms` : "No active alarms"}
      className={cx("relative grid size-9 place-items-center rounded-[10px] hover:bg-slab-2", n ? "text-ink" : "text-ink-2")}
    >
      <Bell className={cx("size-[18px]", counts.critical && counts.unacked && "text-crit")} />
      {n > 0 && (
        <span className={cx("absolute right-1 top-1 min-w-4 rounded-full px-1 text-[10.5px] font-bold leading-4 text-white",
          counts.critical ? "bg-crit" : counts.warning ? "bg-warn" : "bg-info", counts.unacked && counts.critical && "blink")}>
          {n}
        </span>
      )}
    </button>
  );
}

function UserMenu({ compact }: { compact?: boolean }) {
  const me = useStore((s) => s.me);
  const nav = useNavigate();
  if (!me) return null;
  const logout = async () => {
    stopLive();
    await post("/api/auth/logout").catch(() => {});
    useStore.getState().setAuth(null);
    nav("/login");
  };
  const initials = (me.display || me.username).slice(0, 2).toUpperCase();
  return (
    <Menu
      align={compact ? "end" : "start"}
      trigger={
        <button className={cx("flex items-center gap-2.5 rounded-[10px] p-1.5 text-left hover:bg-slab-2", !compact && "w-full")} aria-label="Account menu">
          <span className="grid size-8 shrink-0 place-items-center rounded-full bg-accent-soft text-[12.5px] font-bold text-accent">{initials}</span>
          {!compact && (
            <span className="min-w-0 leading-tight">
              <span className="block truncate text-[14px] font-semibold">{me.display || me.username}</span>
              <span className="block text-[12.5px] capitalize text-ink-2">{me.role}</span>
            </span>
          )}
        </button>
      }
    >
      <MenuLabel>Signed in as {me.username}</MenuLabel>
      <MenuItem icon={<Settings2 />} onSelect={() => nav("/settings")}>Settings</MenuItem>
      <MenuSeparator />
      <MenuItem icon={<LogOut />} onSelect={logout}>Log out</MenuItem>
    </Menu>
  );
}

function NavItems({ collapsed, onNavigate }: { collapsed?: boolean; onNavigate?: () => void }) {
  const me = useStore((s) => s.me);
  return (
    <nav className="flex flex-col gap-0.5" aria-label="Main">
      {NAV.filter((n) => !n.admin || isAdmin(me)).map((n) => (
        <NavLink
          key={n.to}
          to={n.to}
          end={n.to === "/"}
          onClick={onNavigate}
          title={collapsed ? n.label : undefined}
          className={({ isActive }) =>
            cx(
              "group relative flex h-10 items-center gap-3 rounded-[10px] px-3 text-[14.5px] font-medium transition-colors [&>svg]:size-[18px] [&>svg]:shrink-0",
              isActive ? "bg-slab text-ink shadow-[inset_0_0_0_1px_var(--rule)]" : "text-ink-2 hover:bg-slab-2 hover:text-ink",
              collapsed && "justify-center px-0",
            )
          }
        >
          {({ isActive }) => (
            <>
              {isActive && <motion.span layoutId="nav-mark" className="absolute left-0 top-2 h-6 w-[3px] rounded-r bg-accent" />}
              {n.icon}
              {!collapsed && <span className="truncate">{n.label}</span>}
              {!collapsed && n.badge?.()}
              {collapsed && n.badge && <span className="absolute right-1 top-1 scale-75">{n.badge()}</span>}
            </>
          )}
        </NavLink>
      ))}
    </nav>
  );
}

export function Shell() {
  const loc = useLocation();
  const desktop = useMedia("(min-width: 1024px)");
  const mobile = useMedia("(max-width: 767px)");
  const [collapsed, setCollapsed] = useState(() => load("atp.rail") === "collapsed");
  const [more, setMore] = useState(false);
  const palette = usePalette();
  const conn = useStore((s) => s.conn);
  const resolved = usePrefs((s) => s.resolved);
  const railCollapsed = !desktop || collapsed;

  useEffect(() => save("atp.rail", collapsed ? "collapsed" : "open"), [collapsed]);

  // toasts from the live connection ask to go somewhere ("Review" a computer that asks to join)
  const go = useNavigate();
  useEffect(() => {
    const onGo = (e: Event) => go((e as CustomEvent<string>).detail);
    window.addEventListener("atp:navigate", onGo);
    return () => window.removeEventListener("atp:navigate", onGo);
  }, [go]);

  return (
    <div className="min-h-dvh">
      {!mobile && (
        <aside
          className={cx(
            "fixed inset-y-0 left-0 z-30 flex flex-col gap-4 border-r border-rule bg-paper px-3 pb-3 pt-4 transition-[width] duration-200",
            railCollapsed ? "w-[68px]" : "w-[236px]",
          )}
        >
          <div className={cx("flex items-center px-1", railCollapsed ? "justify-center" : "justify-between")}>
            <NavLink to="/" aria-label="Plant overview"><Brand withName={!railCollapsed} /></NavLink>
          </div>
          <button
            onClick={palette.open}
            className={cx("flex h-9 items-center gap-2 rounded-[10px] text-[13.5px] text-ink-3 shadow-[inset_0_0_0_1px_var(--rule)] hover:text-ink-2",
              railCollapsed ? "justify-center" : "px-3")}
            aria-label="Search and commands"
          >
            <Search className="size-4" />
            {!railCollapsed && <><span className="flex-1 text-left">Search</span><Kbd>Ctrl K</Kbd></>}
          </button>
          <NavItems collapsed={railCollapsed} />
          <div className="mt-auto flex flex-col gap-1">
            <NavLink
              to="/settings"
              title={railCollapsed ? "Settings" : undefined}
              className={({ isActive }) => cx("flex h-10 items-center gap-3 rounded-[10px] px-3 text-[14.5px] font-medium [&>svg]:size-[18px]",
                isActive ? "bg-slab text-ink shadow-[inset_0_0_0_1px_var(--rule)]" : "text-ink-2 hover:bg-slab-2 hover:text-ink", railCollapsed && "justify-center px-0")}
            >
              <Settings2 />
              {!railCollapsed && "Settings"}
            </NavLink>
            {desktop && (
              <button onClick={() => setCollapsed(!collapsed)} className={cx("flex h-9 items-center gap-3 rounded-[10px] px-3 text-[13.5px] text-ink-3 hover:bg-slab-2 hover:text-ink-2", railCollapsed && "justify-center px-0")}
                aria-label={collapsed ? "Expand sidebar" : "Collapse sidebar"}>
                {collapsed ? <ChevronsRight className="size-4" /> : <><ChevronsLeft className="size-4" /> Collapse</>}
              </button>
            )}
            <div className="border-t border-rule pt-2"><UserMenu compact={railCollapsed} /></div>
          </div>
        </aside>
      )}

      <div className={cx("flex min-h-dvh flex-col", !mobile && (railCollapsed ? "pl-[68px]" : "pl-[236px]"), "transition-[padding] duration-200")}>
        <header className="sticky top-0 z-20 flex h-14 items-center gap-2 border-b border-rule bg-[color-mix(in_oklab,var(--paper),transparent_12%)] px-4 backdrop-blur-md sm:px-6 pt-[env(safe-area-inset-top)] box-content">
          {mobile && <NavLink to="/" aria-label="Plant overview"><Brand size={28} /></NavLink>}
          <div className="flex-1" />
          {!mobile && <ConnChip />}
          {mobile && conn !== "live" && <WifiOff className="size-4 text-warn" aria-label="Reconnecting" />}
          {mobile && <button onClick={palette.open} aria-label="Search and commands" className="grid size-9 place-items-center rounded-[10px] text-ink-2 hover:bg-slab-2"><Search className="size-[18px]" /></button>}
          <AlarmBell />
          <ThemeToggle />
          {mobile && <UserMenu compact />}
        </header>

        <main className={cx("mx-auto w-full max-w-[1480px] flex-1 px-4 pb-28 pt-5 sm:px-6 lg:pb-10")}>
          <motion.div key={loc.pathname} initial={{ opacity: 0, y: 6 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.22, ease: [0.2, 0.7, 0.2, 1] }}>
            <Outlet />
          </motion.div>
        </main>
      </div>

      {mobile && (
        <nav className="fixed inset-x-0 bottom-0 z-30 border-t border-rule bg-[color-mix(in_oklab,var(--paper),transparent_6%)] pb-[env(safe-area-inset-bottom)] backdrop-blur-md" aria-label="Main">
          <div className="grid grid-cols-5">
            {NAV.slice(0, 4).map((n) => (
              <NavLink key={n.to} to={n.to} end={n.to === "/"} className={({ isActive }) => cx("relative flex h-16 flex-col items-center justify-center gap-1 text-[11.5px] font-semibold [&>svg]:size-5", isActive ? "text-accent" : "text-ink-2")}>
                {n.icon}
                {n.label}
                <span className="absolute right-3 top-2 scale-90">{n.badge?.()}</span>
              </NavLink>
            ))}
            <button onClick={() => setMore(true)} className="flex h-16 flex-col items-center justify-center gap-1 text-[11.5px] font-semibold text-ink-2 [&>svg]:size-5">
              <MenuIcon />
              More
            </button>
          </div>
        </nav>
      )}

      <Dialog open={more} onOpenChange={setMore} title="More">
        <div className="pb-2">
          <NavItems onNavigate={() => setMore(false)} />
          <NavLink to="/settings" onClick={() => setMore(false)} className="mt-0.5 flex h-10 items-center gap-3 rounded-[10px] px-3 text-[14.5px] font-medium text-ink-2 hover:bg-slab-2 [&>svg]:size-[18px]">
            <Settings2 /> Settings
          </NavLink>
        </div>
      </Dialog>

      <AnimatePresence>
        {conn === "down" && (
          <div className="pointer-events-none fixed inset-x-0 bottom-20 z-40 flex justify-center px-4 lg:bottom-6">
            <motion.div
              initial={{ y: 40, opacity: 0 }}
              animate={{ y: 0, opacity: 1 }}
              exit={{ y: 40, opacity: 0 }}
              className="flex items-center gap-2 rounded-full bg-ink px-4 py-2 text-[13.5px] text-paper shadow-pop"
            >
              <WifiOff className="size-4 shrink-0" /> Connection to the server lost. Values are frozen until it's back.
            </motion.div>
          </div>
        )}
      </AnimatePresence>

      <CommandPalette state={palette} />
      <ConfirmHost />
      <Toaster theme={resolved} position={mobile ? "top-center" : "bottom-right"} richColors={false} closeButton offset={24} mobileOffset={{ top: "calc(env(safe-area-inset-top) + 64px)", left: 12, right: 12 }} />
    </div>
  );
}

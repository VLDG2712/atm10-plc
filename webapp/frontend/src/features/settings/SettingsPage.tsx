import { useQuery, useQueryClient } from "@tanstack/react-query";
import { BellRing, Download, Laptop, LogOut, Send, Smartphone } from "lucide-react";
import { useEffect, useState, type ReactNode } from "react";
import { toast } from "sonner";
import { usePageTitle } from "../../app/Shell";
import { del, get, post, put } from "../../lib/api";
import { ago, dateTime, duration, num, si } from "../../lib/format";
import { currentSubscription, install, pushSupported, subscribePush, unsubscribePush, useInstall } from "../../lib/pwa";
import { setSoundEnabled, soundEnabled } from "../../lib/sound";
import { isAdmin, useStore } from "../../lib/store";
import { usePrefs, type MotionPref, type TempUnit, type ThemePref } from "../../lib/theme";
import { cx } from "../../lib/util";
import { Button } from "../../ui/Button";
import { Input, Label, Select, Switch } from "../../ui/Field";
import { Panel } from "../../ui/Panel";
import { Pill } from "../../ui/Pill";
import { Segmented } from "../../ui/Segmented";

export default function SettingsPage() {
  usePageTitle("Settings");
  const me = useStore((s) => s.me);
  return (
    <div className="flex flex-col gap-5">
      <div>
        <h1 className="text-[30px] font-semibold leading-tight">Settings</h1>
        <p className="text-[15px] text-ink-2">The first two sections are for this browser only.</p>
      </div>
      <div className="grid gap-5 lg:grid-cols-2">
        <Appearance />
        <ThisDevice />
        <Account />
        {isAdmin(me) && <Ntfy />}
        {isAdmin(me) && <System />}
      </div>
    </div>
  );
}

function ThemeCard({ value, current, onPick, children, label }: { value: ThemePref; current: ThemePref; onPick: (v: ThemePref, e: React.MouseEvent) => void; children: ReactNode; label: string }) {
  const on = value === current;
  return (
    <button onClick={(e) => onPick(value, e)} aria-pressed={on}
      className={cx("flex flex-1 flex-col gap-2 rounded-[14px] border p-2 text-left transition-colors", on ? "border-accent bg-accent-soft" : "border-rule hover:border-rule-2")}>
      <span className="block h-16 overflow-hidden rounded-[10px] border border-rule">{children}</span>
      <span className="px-1 text-[14px] font-semibold">{label}</span>
    </button>
  );
}

const Swatch = ({ bg, slab, ink, accent }: { bg: string; slab: string; ink: string; accent: string }) => (
  <span className="flex size-full gap-1.5 p-1.5" style={{ background: bg }}>
    <span className="w-5 rounded-[4px]" style={{ background: slab }} />
    <span className="flex flex-1 flex-col gap-1 rounded-[4px] p-1.5" style={{ background: slab }}>
      <span className="h-1.5 w-3/4 rounded-full" style={{ background: ink }} />
      <span className="h-1.5 w-1/2 rounded-full" style={{ background: accent }} />
    </span>
  </span>
);

function Appearance() {
  const { theme, setTheme, motion, setMotion, temp, setTemp } = usePrefs();
  return (
    <Panel title="Appearance">
      <Label>Theme</Label>
      <div className="flex gap-2">
        <ThemeCard value="light" current={theme} label="Light" onPick={(v, e) => setTheme(v, { x: e.clientX, y: e.clientY })}>
          <Swatch bg="#e7eae6" slab="#f5f6f3" ink="#1c2220" accent="#2a7766" />
        </ThemeCard>
        <ThemeCard value="dark" current={theme} label="Dark" onPick={(v, e) => setTheme(v, { x: e.clientX, y: e.clientY })}>
          <Swatch bg="#16181c" slab="#1e2126" ink="#e3e6e9" accent="#62c4ad" />
        </ThemeCard>
        <ThemeCard value="system" current={theme} label="Like the system" onPick={(v, e) => setTheme(v, { x: e.clientX, y: e.clientY })}>
          <span className="flex size-full"><span className="w-1/2"><Swatch bg="#e7eae6" slab="#f5f6f3" ink="#1c2220" accent="#2a7766" /></span><span className="w-1/2"><Swatch bg="#16181c" slab="#1e2126" ink="#e3e6e9" accent="#62c4ad" /></span></span>
        </ThemeCard>
      </div>
      <div className="mt-5 grid gap-4 sm:grid-cols-2">
        <div>
          <Label>Motion</Label>
          <Segmented<MotionPref> value={motion} onChange={setMotion} label="Motion"
            options={[{ value: "system", label: "System" }, { value: "full", label: "Full" }, { value: "reduced", label: "Reduced" }]} />
          <p className="mt-1.5 text-[13px] text-ink-2">Reduced stops flowing pipes and waves; values still update.</p>
        </div>
        <div>
          <Label>Temperatures</Label>
          <Segmented<TempUnit> value={temp} onChange={setTemp} label="Temperature unit"
            options={[{ value: "C", label: "°C" }, { value: "K", label: "K" }, { value: "F", label: "°F" }]} />
        </div>
      </div>
    </Panel>
  );
}

function ThisDevice() {
  const server = useStore((s) => s.server);
  const prompt = useInstall((s) => s.prompt);
  const installed = useInstall((s) => s.installed);
  const [sub, setSub] = useState<{ on: boolean; sev: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [sound, setSound] = useState(soundEnabled());
  const supported = pushSupported() && !!server?.push_key;
  useEffect(() => {
    if (!supported) return;
    currentSubscription().then(async (s) => {
      if (!s) return setSub({ on: false, sev: "warning" });
      const st = await post("/api/push/status", { endpoint: s.endpoint }).catch(() => ({ subscribed: false }));
      setSub({ on: !!st.subscribed, sev: st.min_sev ?? "warning" });
    });
  }, [supported]);
  const toggle = async (on: boolean, sev = sub?.sev ?? "warning") => {
    setBusy(true);
    try {
      if (on) {
        await subscribePush(server!.push_key!, sev);
        toast.success("This device gets alarm notifications");
      } else {
        await unsubscribePush();
        toast.success("Notifications off for this device");
      }
      setSub({ on, sev });
    } catch (e: any) {
      toast.error("Couldn't change notifications", { description: e.message });
    } finally {
      setBusy(false);
    }
  };
  const ios = /iphone|ipad/i.test(navigator.userAgent);
  return (
    <Panel title="This device" sub="Notifications, sound and the app icon">
      <div className="grid gap-5">
        <div>
          {supported ? (
            <>
              <Switch checked={!!sub?.on} disabled={busy || !sub} onChange={(v) => toggle(v)} label="Alarm notifications"
                hint="Rings even when the app is closed. Allow notifications when the browser asks." />
              {sub?.on && (
                <div className="mt-3 flex flex-wrap items-center gap-2 pl-[50px]">
                  <span className="text-[13.5px] text-ink-2">For</span>
                  <Segmented size="sm" value={sub.sev} onChange={(v) => toggle(true, v)} label="Minimum severity"
                    options={[{ value: "critical", label: "Critical" }, { value: "warning", label: "Warnings too" }, { value: "info", label: "Everything" }]} />
                  <Button size="sm" variant="ghost" icon={<Send className="size-4" />} onClick={() => post("/api/notify/test").then(() => toast.success("Test sent"))}>Test</Button>
                </div>
              )}
            </>
          ) : (
            <p className="text-[14px] text-ink-2">
              <BellRing className="mr-1.5 inline size-4" />
              {__DEMO__ ? "Notifications work in the real app, not in this demo." : ios && !installed ? "On iPhone, add the app to the home screen first (Share, Add to Home Screen); then notifications can be switched on here." : "This browser can't receive push notifications."}
            </p>
          )}
        </div>
        <Switch checked={sound} onChange={(v) => { setSound(v); setSoundEnabled(v); }} label="Chime for new alarms" hint="While the app is open." />
        <div className="flex flex-wrap items-center gap-3 rounded-[12px] bg-slab-2 p-3">
          {installed ? <Smartphone className="size-5 text-accent" /> : <Laptop className="size-5 text-ink-2" />}
          <div className="min-w-0 flex-1 text-[14px]">
            {installed ? "Running as an installed app." : prompt ? "Install it as an app: own window, home screen icon, faster start." : ios ? "Share, then Add to Home Screen, to install it." : "Your browser's menu can install it as an app."}
          </div>
          {prompt && !installed && <Button size="sm" variant="primary" icon={<Download className="size-4" />} onClick={install}>Install</Button>}
        </div>
      </div>
    </Panel>
  );
}

function Account() {
  const me = useStore((s) => s.me);
  const [cur, setCur] = useState("");
  const [pw, setPw] = useState("");
  const [busy, setBusy] = useState(false);
  const sessions = useQuery({ queryKey: ["sessions"], queryFn: () => get<any[]>("/api/me/sessions"), enabled: !__DEMO__ });
  const qc = useQueryClient();
  const change = async () => {
    setBusy(true);
    try {
      await post("/api/me/password", { current: cur, new: pw });
      toast.success("Password changed", { description: "Other sessions were logged out." });
      setCur(""); setPw("");
      qc.invalidateQueries({ queryKey: ["sessions"] });
    } catch (e: any) {
      toast.error("Couldn't change the password", { description: e.message });
    } finally {
      setBusy(false);
    }
  };
  return (
    <Panel title="Account" sub={`${me?.username}, ${me?.role}`}>
      <div className="grid gap-3 sm:grid-cols-2">
        <div><Label htmlFor="pw-c">Current password</Label><Input id="pw-c" type="password" value={cur} onChange={(e) => setCur(e.target.value)} autoComplete="current-password" /></div>
        <div><Label htmlFor="pw-n" hint="10+ characters">New password</Label><Input id="pw-n" type="password" value={pw} onChange={(e) => setPw(e.target.value)} autoComplete="new-password" /></div>
      </div>
      <div className="mt-3 flex justify-end"><Button variant="primary" busy={busy} disabled={!cur || pw.length < 10} onClick={change}>Change password</Button></div>
      <div className="mt-5">
        <div className="mb-1.5 text-[13.5px] font-semibold">Where you're logged in</div>
        <ul className="grid gap-1.5">
          {sessions.data?.map((s) => (
            <li key={s.id} className="flex items-center gap-3 rounded-[10px] bg-slab-2 px-3 py-2 text-[13.5px]">
              <div className="min-w-0 flex-1">
                <div className="truncate">{browserName(s.ua)} {s.current && <Pill tone="ok" dot={false}>this one</Pill>}</div>
                <div className="text-[12.5px] text-ink-2">{s.ip ?? "?"}, active {ago(s.last_seen_at)}</div>
              </div>
              {!s.current && <Button size="sm" variant="ghost" icon={<LogOut className="size-4" />} onClick={() => del(`/api/me/sessions/${s.id}`).then(() => qc.invalidateQueries({ queryKey: ["sessions"] }))}>End</Button>}
            </li>
          ))}
        </ul>
      </div>
    </Panel>
  );
}

function browserName(ua: string = "") {
  const b = /Firefox/.test(ua) ? "Firefox" : /Edg\//.test(ua) ? "Edge" : /Chrome/.test(ua) ? "Chrome" : /Safari/.test(ua) ? "Safari" : "Browser";
  const os = /Android/.test(ua) ? "Android" : /iPhone|iPad/.test(ua) ? "iOS" : /Windows/.test(ua) ? "Windows" : /Mac OS/.test(ua) ? "macOS" : /Linux/.test(ua) ? "Linux" : "";
  return os ? `${b} on ${os}` : b;
}

function Ntfy() {
  const q = useQuery({ queryKey: ["notify"], queryFn: () => get<any>("/api/notify") });
  const [f, setF] = useState<any>(null);
  useEffect(() => { if (q.data) setF(q.data); }, [q.data]);
  if (!f) return <Panel title="Phone notifications (ntfy)"><div className="h-40" /></Panel>;
  const save = async () => {
    try {
      setF(await put("/api/notify", f));
      toast.success("Saved");
    } catch (e: any) {
      toast.error("Couldn't save", { description: e.message });
    }
  };
  return (
    <Panel title="Phone notifications (ntfy)" sub="For every admin's phone at once, via ntfy.sh or your own ntfy server">
      <div className="grid gap-3">
        <div className="grid gap-3 sm:grid-cols-[1.3fr_1fr]">
          <div><Label htmlFor="nt-s">Server</Label><Input id="nt-s" value={f.ntfy_server} onChange={(e) => setF({ ...f, ntfy_server: e.target.value })} placeholder="https://ntfy.sh" /></div>
          <div><Label htmlFor="nt-t" hint="hard to guess">Topic</Label><Input id="nt-t" value={f.ntfy_topic} onChange={(e) => setF({ ...f, ntfy_topic: e.target.value })} placeholder="atm10-plant-7f3k" /></div>
        </div>
        <div className="grid gap-3 sm:grid-cols-[1.3fr_1fr]">
          <div><Label htmlFor="nt-k" hint="optional">Access token</Label><Input id="nt-k" type="password" value={f.ntfy_token} onChange={(e) => setF({ ...f, ntfy_token: e.target.value })} placeholder="tk_…" /></div>
          <div><Label htmlFor="nt-m">Send</Label>
            <Select id="nt-m" value={f.ntfy_min_sev} onChange={(e) => setF({ ...f, ntfy_min_sev: e.target.value })}>
              <option value="critical">Critical only</option><option value="warning">Warnings and critical</option><option value="info">Everything</option>
            </Select></div>
        </div>
        <Switch checked={!!f.push_enabled} onChange={(v) => setF({ ...f, push_enabled: v })} label="Allow browser notifications" hint="Each person switches them on for their own devices." />
        <div className="flex justify-end gap-2">
          <Button variant="ghost" icon={<Send className="size-4" />} onClick={() => post("/api/notify/test").then((r) => toast.success("Test sent", { description: `ntfy: ${r.ntfy}, browsers: ${r.push}` })).catch((e) => toast.error(e.message))}>Send a test</Button>
          <Button variant="primary" onClick={save}>Save</Button>
        </div>
      </div>
    </Panel>
  );
}

function System() {
  const q = useQuery({ queryKey: ["system"], queryFn: () => get<any>("/api/system"), refetchInterval: 30_000 });
  const s = q.data;
  const rows: [string, ReactNode][] = s ? [
    ["Version", `${s.version} (protocol v${s.protocol}, Python ${s.python})`],
    ["Running for", duration(s.uptime)],
    ["Database", `${si(s.db_bytes)}B`],
    ["Recorded", `${num(s.counts.raw)} samples, ${num(s.counts.m1)} minute and ${num(s.counts.h1)} hour averages`],
    ["Logs", `${num(s.counts.events)} PLC lines, ${num(s.counts.audit)} audit entries`],
    ["Connected", `${s.devices_online} devices, ${s.ui_clients} browsers`],
    ["Offline after", `${s.settings.offline_s} s without data`],
    ["Kept", `raw ${s.settings.keep_raw_h} h, minutes ${s.settings.keep_1m_d} d, hours ${s.settings.keep_1h_d} d`],
    ["Updates from", `${s.updates.repo} (${s.updates.refs.join(", ")})${s.updates.checked ? `, checked ${dateTime(s.updates.checked)}` : ""}${s.updates.error ? `: ${s.updates.error}` : ""}`],
    ["Legacy PLC_TOKEN", s.settings.legacy_token ? "accepted" : "not set"],
  ] : [];
  return (
    <Panel title="Server" sub="Set through the environment (.env)">
      <dl>
        {rows.map(([k, v]) => (
          <div key={k} className="flex items-baseline justify-between gap-4 border-b border-rule py-2 last:border-0 text-[14px]">
            <dt className="shrink-0 text-ink-2">{k}</dt>
            <dd className="min-w-0 text-right">{v}</dd>
          </div>
        ))}
      </dl>
    </Panel>
  );
}

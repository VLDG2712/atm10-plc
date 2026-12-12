import { motion } from "motion/react";
import { AlertCircle, LogIn } from "lucide-react";
import { useState } from "react";
import { Navigate, useNavigate, useSearchParams } from "react-router";
import { Brand } from "../../app/Brand";
import { ThemeToggle } from "../../app/Shell";
import { get, post } from "../../lib/api";
import { chemColor } from "../../lib/chem";
import { useStore } from "../../lib/store";
import type { ServerInfo, User } from "../../lib/types";
import { Button } from "../../ui/Button";
import { Input, Label } from "../../ui/Field";

/** The plant drawing itself: pipes first, then the tanks fill and product starts to move. */
function LoginArt() {
  const tanks = [
    { x: 150, tag: "H2", level: 0.72 },
    { x: 150, tag: "O2", level: 0.48, y: 300 },
    { x: 370, tag: "HCL", level: 0.61 },
    { x: 370, tag: "D2", level: 0.83, y: 300 },
  ];
  const pipes = [
    "M60 150 H118", "M60 340 H118", "M186 150 H250 Q262 150 262 162 V188 Q262 200 274 200 H338",
    "M186 340 H250 Q262 340 262 328 V212 Q262 200 274 200 H338", "M406 150 H470", "M406 340 H452 Q470 340 470 322 V262",
  ];
  return (
    <svg viewBox="0 0 560 460" className="h-auto w-full max-w-[560px]" aria-hidden>
      {pipes.map((d, i) => (
        <g key={i}>
          <motion.path d={d} fill="none" stroke="var(--pipe)" strokeWidth={9} strokeLinecap="round" strokeLinejoin="round"
            initial={{ pathLength: 0 }} animate={{ pathLength: 1 }} transition={{ delay: 0.2 + i * 0.12, duration: 0.8, ease: "easeInOut" }} />
          <motion.path d={d} fill="none" stroke={chemColor(["H2", "O2", "H2", "O2", "HCL", "D2"][i])} strokeWidth={3.5} strokeLinecap="round"
            strokeDasharray="5 7" className="pipe-flow" initial={{ opacity: 0 }} animate={{ opacity: 1 }} transition={{ delay: 1.6 + i * 0.1 }} />
        </g>
      ))}
      {tanks.map((t, i) => {
        const y = t.y ?? 80;
        const h = 140;
        return (
          <g key={t.tag}>
            <motion.rect x={t.x - 36} y={y} width={72} height={h} rx={16} fill="var(--vessel)" stroke="var(--rule-2)" strokeWidth={2}
              initial={{ opacity: 0, y: y + 10 }} animate={{ opacity: 1, y }} transition={{ delay: 0.1 + i * 0.1, type: "spring", stiffness: 200, damping: 20 }} />
            <clipPath id={`lt${i}`}><rect x={t.x - 32} y={y + 4} width={64} height={h - 8} rx={12} /></clipPath>
            <motion.rect x={t.x - 32} width={64} clipPath={`url(#lt${i})`} fill={chemColor(t.tag)}
              initial={{ y: y + h - 4, height: 0 }} animate={{ y: y + 4 + (h - 8) * (1 - t.level), height: (h - 8) * t.level }}
              transition={{ delay: 0.9 + i * 0.15, duration: 1.4, ease: [0.2, 0.7, 0.2, 1] }} />
          </g>
        );
      })}
      <motion.g initial={{ opacity: 0, scale: 0.8 }} animate={{ opacity: 1, scale: 1 }} transition={{ delay: 0.7, type: "spring" }} style={{ transformOrigin: "470px 200px" }}>
        <circle cx={470} cy={200} r={62} fill="var(--slab)" stroke="var(--rule-2)" strokeWidth={2} />
        <circle cx={470} cy={200} r={34} fill="var(--vessel)" stroke="var(--rule)" />
        <motion.circle cx={470} cy={200} r={50} fill="none" stroke="#d18cff" strokeWidth={6} strokeOpacity={0.55}
          animate={{ strokeOpacity: [0.35, 0.75, 0.35] }} transition={{ duration: 2.6, repeat: Infinity, delay: 2 }} />
        <circle cx={470} cy={200} r={48} fill="none" stroke="#e7a6ff" strokeWidth={2} strokeDasharray="2 9" className="spin-slow" />
      </motion.g>
    </svg>
  );
}

export function LoginPage() {
  const me = useStore((s) => s.me);
  const [sp] = useSearchParams();
  const nav = useNavigate();
  const [username, setUsername] = useState(__DEMO__ ? "demo" : "");
  const [password, setPassword] = useState(__DEMO__ ? "demo-password" : "");
  const [remember, setRemember] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const next = sp.get("next") || "/";
  if (me) return <Navigate to={next} replace />;

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await post("/api/auth/login", { username: username.trim(), password, remember });
      const r = await get<{ user: User; server: ServerInfo }>("/api/me");
      useStore.getState().setAuth(r.user, r.server);
      nav(next.startsWith("/") ? next : "/", { replace: true });
    } catch (err: any) {
      setError(err.message ?? "Couldn't log in.");
      setBusy(false);
    }
  };

  return (
    <div className="grid min-h-dvh lg:grid-cols-[minmax(0,1.1fr)_minmax(420px,0.9fr)]">
      <div className="relative hidden flex-col justify-between overflow-hidden border-r border-rule bg-[color-mix(in_oklab,var(--paper),var(--slab)_50%)] p-10 lg:flex">
        <Brand withName size={36} />
        <div className="mx-auto w-full max-w-[560px]"><LoginArt /></div>
        <p className="max-w-[46ch] text-[15px] text-ink-2">
          Tanks, machines and the fusion reactor of your ATM10 base, live from the CC:Tweaked PLCs that run them.
        </p>
      </div>
      <div className="relative flex flex-col justify-center px-6 py-10 sm:px-12">
        <div className="absolute right-4 top-4"><ThemeToggle /></div>
        <div className="mx-auto w-full max-w-[380px]">
          <div className="mb-8 lg:hidden"><Brand withName size={36} /></div>
          <h1 className="text-[32px] font-semibold leading-tight">Control room</h1>
          <p className="mt-1 text-[15px] text-ink-2">Log in to watch and run the plant.</p>
          <form onSubmit={submit} className="mt-8 grid gap-4">
            <div>
              <Label htmlFor="u">Username</Label>
              <Input id="u" value={username} onChange={(e) => setUsername(e.target.value)} autoComplete="username" autoCapitalize="none" spellCheck={false} required />
            </div>
            <div>
              <Label htmlFor="p">Password</Label>
              <Input id="p" type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="current-password" required />
            </div>
            <label className="flex cursor-pointer items-center gap-2.5 text-[14px]">
              <input type="checkbox" checked={remember} onChange={(e) => setRemember(e.target.checked)} className="size-4 accent-[var(--accent)]" />
              Keep me logged in on this device
            </label>
            {error && (
              <motion.div initial={{ opacity: 0, y: -4 }} animate={{ opacity: 1, y: 0 }} className="flex items-center gap-2 rounded-[10px] bg-crit-soft px-3 py-2 text-[14px] text-crit" role="alert">
                <AlertCircle className="size-4 shrink-0" /> {error}
              </motion.div>
            )}
            <Button type="submit" variant="primary" size="lg" busy={busy} icon={<LogIn className="size-4" />}>Log in</Button>
          </form>
          {__DEMO__ && <p className="mt-6 rounded-[12px] bg-accent-soft p-3 text-[13.5px] text-accent">This is a demo with a simulated plant. Any password works.</p>}
        </div>
      </div>
    </div>
  );
}

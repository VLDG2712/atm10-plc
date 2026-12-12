import { motion } from "motion/react";
import { SunMedium } from "lucide-react";
import { useCommands } from "../../lib/commands";
import { ago, duration, gameClock, isNum } from "../../lib/format";
import type { Device } from "../../lib/types";
import { cx } from "../../lib/util";
import { Button } from "../../ui/Button";
import { Tip } from "../../ui/Field";
import { Panel } from "../../ui/Panel";
import { Pill } from "../../ui/Pill";
import { DeviceLog } from "./DeviceLog";

/** 24-hour dial: midnight at the bottom, noon at the top, the night arc shaded. */
function SkyDial({ time, dusk = 18, dawn = 6, size = 260 }: { time?: number; dusk?: number; dawn?: number; size?: number }) {
  const c = size / 2;
  const r = c - 22;
  const ang = (h: number) => ((h / 24) * 360 + 90) * (Math.PI / 180);
  const at = (h: number, rr = r) => [c + rr * Math.cos(ang(h)), c + rr * Math.sin(ang(h))];
  const arc = (h0: number, h1: number, rr: number) => {
    const span = ((h1 - h0 + 24) % 24) || 24;
    const [x0, y0] = at(h0, rr);
    const [x1, y1] = at(h1, rr);
    return `M ${x0} ${y0} A ${rr} ${rr} 0 ${span > 12 ? 1 : 0} 1 ${x1} ${y1}`;
  };
  const t = isNum(time) ? time : 12;
  const night = t >= dusk || t < dawn;
  const [mx, my] = at(t);
  return (
    <svg viewBox={`0 0 ${size} ${size}`} width={size} height={size} className="max-w-full" role="img" aria-label={`Game time ${gameClock(time)}`}>
      <circle cx={c} cy={c} r={r} fill="none" stroke="var(--accent-soft)" strokeWidth={18} />
      <path d={arc(dusk, dawn, r)} fill="none" stroke="var(--well)" strokeWidth={18} />
      {[0, 3, 6, 9, 12, 15, 18, 21].map((h) => {
        const [x0, y0] = at(h, r - 14);
        const [x1, y1] = at(h, r - 20);
        const [lx, ly] = at(h, r - 32);
        return (
          <g key={h}>
            <line x1={x0} y1={y0} x2={x1} y2={y1} stroke="var(--ink-3)" strokeWidth={h % 6 ? 1 : 2} />
            {h % 6 === 0 && <text x={lx} y={ly + 4} textAnchor="middle" fontSize={12} fill="var(--ink-2)" className="tnum">{String(h).padStart(2, "0")}</text>}
          </g>
        );
      })}
      <motion.g initial={false} animate={{ x: mx, y: my }} transition={{ type: "spring", stiffness: 60, damping: 16 }}>
        {night ? (
          <g>
            <circle r={11} fill="#d9dcf5" />
            <circle r={9} cx={4} cy={-3} fill="var(--slab)" />
          </g>
        ) : (
          <g>
            {Array.from({ length: 8 }, (_, i) => (
              <line key={i} x1={0} y1={-12} x2={0} y2={-16} stroke="#f2b84a" strokeWidth={2} strokeLinecap="round" transform={`rotate(${i * 45})`} />
            ))}
            <circle r={9} fill="#f2b84a" />
          </g>
        )}
      </motion.g>
    </svg>
  );
}

export function CelestialView({ dev }: { dev: Device }) {
  const s = dev.state ?? {};
  const { run, why, isBusy } = useCommands(dev);
  const reason = why("pulse") ?? (!s.night ? "It's day in the game: the manipulator only skips nights" : undefined);
  return (
    <div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
      <Panel title="Sky" sub="Game time as this station sees it">
        <div className="flex flex-col items-center gap-4 sm:flex-row sm:items-center">
          <div className="relative">
            <SkyDial time={s.time} dusk={s.dusk} dawn={s.dawn} />
            <div className="absolute inset-0 flex flex-col items-center justify-center">
              <span className="readout text-[42px] leading-none">{gameClock(s.time)}</span>
              <span className="mt-1 text-[14px] text-ink-2">{dev.online ? (s.night ? "Night" : "Day") : "No data"}</span>
            </div>
          </div>
          <div className="grid flex-1 gap-3 text-[14px]">
            <p className="text-ink-2">
              At dusk the fusion PLC asks this station for a sunrise; it pulses the Celestial Manipulator so the solar neutron
              activators keep making tritium.
            </p>
            <div className="flex flex-wrap gap-2">
              <Pill tone={s.pulsing ? "accent" : "idle"}>{s.pulsing ? "Pulsing now" : "Relay off"}</Pill>
              <Pill tone={s.relay_ok === false ? "warn" : "idle"}>{s.relay_ok === false ? `Relay ${s.relay} missing` : `Relay: ${s.relay ?? "–"}`}</Pill>
            </div>
            <Tip content={reason}>
              <span className="w-fit">
                <Button variant="primary" icon={<SunMedium className="size-4" />} disabled={!!reason} busy={isBusy("pulse")} onClick={() => run("pulse")}>
                  Skip to sunrise
                </Button>
              </span>
            </Tip>
          </div>
        </div>
      </Panel>
      <Panel title="Station">
        <dl className="grid grid-cols-[auto_1fr] gap-x-6 gap-y-2 text-[14px]">
          <dt className="text-ink-2">Link to {s.master ?? "master"}</dt>
          <dd className={cx("text-right font-semibold", s.link_ok ? "text-accent" : "text-warn")}>{s.link_ok ? "OK" : s.link_lost ? "Lost" : "Never heard"}</dd>
          <dt className="text-ink-2">Nights skipped</dt>
          <dd className="tnum text-right">{s.pulses ?? 0}</dd>
          <dt className="text-ink-2">Last pulse</dt>
          <dd className="text-right">{isNum(s.last_pulse_ago) ? `${duration(s.last_pulse_ago)} ago` : "not since start"}</dd>
          <dt className="text-ink-2">Night</dt>
          <dd className="tnum text-right">{gameClock(s.dusk)} to {gameClock(s.dawn)}</dd>
          <dt className="text-ink-2">Pulses at least</dt>
          <dd className="text-right">{s.min_gap ?? "–"} s apart</dd>
          <dt className="text-ink-2">Last refusal</dt>
          <dd className="text-right text-warn">{s.refused ?? <span className="text-ink-3">none</span>}</dd>
          <dt className="text-ink-2">Updated</dt>
          <dd className="text-right">{ago(dev.state_at)}</dd>
        </dl>
        {s.migrated && <p className="mt-3 rounded-[10px] bg-warn-soft p-2.5 text-[13px] text-warn">{s.migrated}</p>}
      </Panel>
      <div className="lg:col-span-2"><DeviceLog dev={dev} /></div>
    </div>
  );
}

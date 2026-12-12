import type { ReactNode } from "react";
import { cx } from "../lib/util";

export type Tone = "ok" | "warn" | "crit" | "info" | "idle" | "off" | "accent";

const TONES: Record<Tone, string> = {
  ok: "bg-accent-soft text-accent",
  accent: "bg-accent text-accent-ink",
  warn: "bg-warn-soft text-warn",
  crit: "bg-crit-soft text-crit",
  info: "bg-info-soft text-info",
  idle: "bg-slab-2 text-ink-2",
  off: "text-ink-3 shadow-[inset_0_0_0_1px_var(--rule-2)]",
};
const DOTS: Record<Tone, string> = {
  ok: "bg-accent",
  accent: "bg-accent-ink",
  warn: "bg-warn",
  crit: "bg-crit",
  info: "bg-info",
  idle: "bg-ink-3",
  off: "bg-transparent shadow-[inset_0_0_0_1.5px_var(--ink-3)]",
};

export function Pill({ tone = "idle", dot = true, blink, children, className }: {
  tone?: Tone; dot?: boolean; blink?: boolean; children: ReactNode; className?: string;
}) {
  return (
    <span className={cx("inline-flex h-[22px] items-center gap-1.5 rounded-full px-2.5 text-[12.5px] font-semibold [font-stretch:90%] whitespace-nowrap", TONES[tone], className)}>
      {dot && <span className={cx("size-1.5 shrink-0 rounded-full", DOTS[tone], blink && "blink")} />}
      {children}
    </span>
  );
}

export function Dot({ tone = "idle", pulse, className }: { tone?: Tone; pulse?: boolean; className?: string }) {
  return (
    <span className={cx("relative inline-flex size-2.5 shrink-0", className)}>
      {pulse && <span className={cx("absolute inset-0 animate-ping rounded-full opacity-50", DOTS[tone])} />}
      <span className={cx("relative inline-flex size-2.5 rounded-full", DOTS[tone])} />
    </span>
  );
}

export const SEV_TONE: Record<string, Tone> = { critical: "crit", warning: "warn", info: "info" };
export const SEV_LABEL: Record<string, string> = { critical: "Critical", warning: "Warning", info: "Notice" };

/** machine states as the PLC reports them */
export const STATE_TONE: Record<string, Tone> = { RUN: "ok", STOP: "idle", BLOCKED: "warn", OFF: "off" };
export const STATE_LABEL: Record<string, string> = { RUN: "Running", STOP: "Standby", BLOCKED: "Blocked", OFF: "Off" };

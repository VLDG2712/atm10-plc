import { motion } from "motion/react";
import { useId, type ReactNode } from "react";
import { cx } from "../lib/util";

export function Tabs<T extends string>({ value, onChange, tabs, className }: {
  value: T;
  onChange: (v: T) => void;
  tabs: { value: T; label: ReactNode; badge?: ReactNode }[];
  className?: string;
}) {
  const id = useId();
  return (
    <div role="tablist" className={cx("scroll-thin flex gap-1 overflow-x-auto border-b border-rule", className)}>
      {tabs.map((t) => {
        const active = t.value === value;
        return (
          <button
            key={t.value}
            role="tab"
            aria-selected={active}
            onClick={() => onChange(t.value)}
            className={cx("relative flex h-11 shrink-0 items-center gap-2 px-3 text-[14.5px] font-semibold transition-colors", active ? "text-ink" : "text-ink-2 hover:text-ink")}
          >
            {t.label}
            {t.badge}
            {active && <motion.span layoutId={`tab-${id}`} className="absolute inset-x-2 -bottom-px h-[2.5px] rounded-full bg-accent" transition={{ type: "spring", stiffness: 500, damping: 38 }} />}
          </button>
        );
      })}
    </div>
  );
}

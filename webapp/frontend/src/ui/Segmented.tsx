import { motion } from "motion/react";
import { useId, type ReactNode } from "react";
import { cx } from "../lib/util";

export interface SegOption<T extends string> {
  value: T;
  label: ReactNode;
  tone?: "default" | "caution" | "off";
  title?: string;
}

/** Segmented control. The selection slides between options (it shows where the value moved). */
export function Segmented<T extends string>({ value, options, onChange, disabled, size = "md", busy, className, label }: {
  value: T | null | undefined;
  options: SegOption<T>[];
  onChange: (v: T) => void;
  disabled?: boolean;
  busy?: boolean;
  size?: "sm" | "md";
  className?: string;
  label?: string;
}) {
  const id = useId();
  return (
    <div
      role="radiogroup"
      aria-label={label}
      className={cx(
        "relative inline-flex rounded-[10px] bg-slab-2 p-[3px] shadow-[inset_0_0_0_1px_var(--rule)]",
        disabled && "opacity-55",
        busy && "animate-pulse",
        className,
      )}
    >
      {options.map((o) => {
        const active = o.value === value;
        return (
          <button
            key={o.value}
            role="radio"
            aria-checked={active}
            title={o.title}
            disabled={disabled}
            onClick={() => !active && onChange(o.value)}
            className={cx(
              "relative z-0 inline-flex items-center justify-center font-semibold [font-stretch:90%] transition-colors",
              size === "sm" ? "h-7 min-w-12 px-2.5 text-[12.5px]" : "h-8 min-w-14 px-3 text-[13.5px]",
              active ? "text-ink" : "text-ink-2 enabled:hover:text-ink",
            )}
          >
            {active && (
              <motion.span
                layoutId={`seg-${id}`}
                transition={{ type: "spring", stiffness: 520, damping: 38 }}
                className={cx(
                  "absolute inset-0 -z-10 rounded-[8px] shadow-[0_1px_2px_rgb(0_0_0/0.12),inset_0_0_0_1px_var(--rule)]",
                  o.tone === "caution" ? "hatch bg-[color-mix(in_oklab,var(--slab),var(--warn-strong)_18%)]" :
                  o.tone === "off" ? "bg-slab" : "bg-slab",
                )}
              />
            )}
            <span className={cx(active && o.tone === "caution" && "text-warn", active && o.tone === "off" && "text-ink-2")}>{o.label}</span>
          </button>
        );
      })}
    </div>
  );
}

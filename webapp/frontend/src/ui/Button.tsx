import { forwardRef, type ButtonHTMLAttributes, type ReactNode } from "react";
import { Loader2 } from "lucide-react";
import { cx } from "../lib/util";

type Variant = "primary" | "secondary" | "ghost" | "danger" | "quiet-danger";
type Size = "sm" | "md" | "lg";

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: Variant;
  size?: Size;
  icon?: ReactNode;
  busy?: boolean;
}

const VARIANTS: Record<Variant, string> = {
  primary: "bg-accent text-accent-ink hover:brightness-[1.06] shadow-[inset_0_1px_0_rgb(255_255_255/0.18)]",
  secondary: "bg-slab-2 text-ink border border-rule hover:border-rule-2 hover:bg-[color-mix(in_oklab,var(--slab-2),var(--ink)_4%)]",
  ghost: "text-ink-2 hover:text-ink hover:bg-slab-2",
  danger: "bg-crit text-white hover:brightness-[1.06]",
  "quiet-danger": "text-crit border border-[color-mix(in_oklab,var(--crit),transparent_65%)] hover:bg-crit-soft",
};
const SIZES: Record<Size, string> = {
  sm: "h-8 px-3 text-[13.5px] gap-1.5 rounded-[9px]",
  md: "h-9 px-3.5 text-[14px] gap-2 rounded-[10px]",
  lg: "h-11 px-5 text-[15px] gap-2 rounded-[12px]",
};

export const Button = forwardRef<HTMLButtonElement, ButtonProps>(function Button(
  { variant = "secondary", size = "md", icon, busy, className, children, disabled, ...rest },
  ref,
) {
  return (
    <button
      ref={ref}
      disabled={disabled || busy}
      className={cx(
        "inline-flex select-none items-center justify-center whitespace-nowrap font-semibold [font-stretch:92%] transition-[background,border-color,filter,transform,opacity] duration-150 active:scale-[0.98] disabled:opacity-45 disabled:active:scale-100",
        VARIANTS[variant],
        SIZES[size],
        className,
      )}
      {...rest}
    >
      {busy ? <Loader2 className="size-4 animate-spin" aria-hidden /> : icon}
      {children}
    </button>
  );
});

export const IconButton = forwardRef<HTMLButtonElement, ButtonHTMLAttributes<HTMLButtonElement> & { label: string; size?: "sm" | "md" }>(
  function IconButton({ label, className, size = "md", children, ...rest }, ref) {
    return (
      <button
        ref={ref}
        aria-label={label}
        title={label}
        className={cx(
          "inline-flex shrink-0 items-center justify-center rounded-[10px] text-ink-2 transition-colors hover:bg-slab-2 hover:text-ink disabled:opacity-40",
          size === "md" ? "size-9" : "size-8",
          className,
        )}
        {...rest}
      >
        {children}
      </button>
    );
  },
);

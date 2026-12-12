import { Switch as RSwitch, Tooltip as RTooltip, DropdownMenu as RMenu } from "radix-ui";
import { forwardRef, useState, type InputHTMLAttributes, type ReactNode, type SelectHTMLAttributes } from "react";
import { Check, Copy, Eye, EyeOff } from "lucide-react";
import { motion } from "motion/react";
import { copy, cx } from "../lib/util";
import { toast } from "sonner";

export function Label({ children, hint, htmlFor }: { children: ReactNode; hint?: ReactNode; htmlFor?: string }) {
  return (
    <label htmlFor={htmlFor} className="mb-1.5 block">
      <span className="text-[13.5px] font-semibold text-ink">{children}</span>
      {hint && <span className="ml-1.5 text-[12.5px] text-ink-3">{hint}</span>}
    </label>
  );
}

const fieldCls =
  "h-10 w-full rounded-[10px] border border-rule bg-[var(--vessel)] px-3 text-[14.5px] text-ink outline-none transition-[border-color,box-shadow] placeholder:text-ink-3 focus:border-[var(--accent-line)] focus:shadow-[0_0_0_3px_var(--accent-soft)] disabled:opacity-60";

export const Input = forwardRef<HTMLInputElement, InputHTMLAttributes<HTMLInputElement>>(function Input({ className, ...p }, ref) {
  return <input ref={ref} className={cx(fieldCls, className)} {...p} />;
});

export function Select({ className, children, ...p }: SelectHTMLAttributes<HTMLSelectElement>) {
  return (
    <select className={cx(fieldCls, "appearance-none bg-[length:16px] bg-[right_10px_center] bg-no-repeat pr-9", className)}
      style={{ backgroundImage: "url(\"data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='%23888' stroke-width='2'%3E%3Cpath d='m6 9 6 6 6-6'/%3E%3C/svg%3E\")" }}
      {...p}
    >
      {children}
    </select>
  );
}

export function Textarea({ className, ...p }: React.TextareaHTMLAttributes<HTMLTextAreaElement>) {
  return <textarea className={cx(fieldCls, "h-auto min-h-20 py-2", className)} {...p} />;
}

export function Switch({ checked, onChange, label, disabled, hint }: { checked: boolean; onChange: (v: boolean) => void; label?: ReactNode; disabled?: boolean; hint?: ReactNode }) {
  return (
    <label className={cx("flex cursor-pointer items-start gap-3", disabled && "cursor-not-allowed opacity-55")}>
      <RSwitch.Root
        checked={checked}
        disabled={disabled}
        onCheckedChange={onChange}
        className="relative mt-0.5 h-[22px] w-[38px] shrink-0 rounded-full bg-rule-2 transition-colors data-[state=checked]:bg-accent"
      >
        <RSwitch.Thumb asChild>
          <motion.span
            layout
            transition={{ type: "spring", stiffness: 600, damping: 36 }}
            className={cx("block size-[18px] rounded-full bg-white shadow-[0_1px_3px_rgb(0_0_0/0.3)]", checked ? "ml-[18px]" : "ml-[2px]")}
          />
        </RSwitch.Thumb>
      </RSwitch.Root>
      {(label || hint) && (
        <span className="min-w-0">
          {label && <span className="block text-[14.5px] leading-snug">{label}</span>}
          {hint && <span className="block text-[13px] text-ink-2">{hint}</span>}
        </span>
      )}
    </label>
  );
}

export function Tip({ content, children, side = "top" }: { content: ReactNode; children: ReactNode; side?: "top" | "bottom" | "left" | "right" }) {
  if (!content) return <>{children}</>;
  return (
    <RTooltip.Root delayDuration={250}>
      <RTooltip.Trigger asChild>{children}</RTooltip.Trigger>
      <RTooltip.Portal>
        <RTooltip.Content
          side={side}
          sideOffset={6}
          className="z-[60] max-w-[280px] rounded-lg bg-ink px-2.5 py-1.5 text-[12.5px] leading-snug text-paper shadow-pop data-[state=delayed-open]:animate-in"
        >
          {content}
          <RTooltip.Arrow className="fill-ink" />
        </RTooltip.Content>
      </RTooltip.Portal>
    </RTooltip.Root>
  );
}

export function Menu({ trigger, children, align = "end" }: { trigger: ReactNode; children: ReactNode; align?: "start" | "end" }) {
  return (
    <RMenu.Root>
      <RMenu.Trigger asChild>{trigger}</RMenu.Trigger>
      <RMenu.Portal>
        <RMenu.Content
          align={align}
          sideOffset={6}
          className="z-[60] min-w-[200px] rounded-xl border border-rule bg-slab p-1 shadow-pop"
        >
          {children}
        </RMenu.Content>
      </RMenu.Portal>
    </RMenu.Root>
  );
}

export function MenuItem({ children, onSelect, icon, danger, disabled }: { children: ReactNode; onSelect: () => void; icon?: ReactNode; danger?: boolean; disabled?: boolean }) {
  return (
    <RMenu.Item
      disabled={disabled}
      onSelect={onSelect}
      className={cx(
        "flex h-9 cursor-pointer select-none items-center gap-2.5 rounded-lg px-2.5 text-[14px] outline-none data-[disabled]:opacity-45 data-[highlighted]:bg-slab-2",
        danger ? "text-crit" : "text-ink",
      )}
    >
      {icon && <span className="text-ink-3 [&>svg]:size-4">{icon}</span>}
      {children}
    </RMenu.Item>
  );
}

export const MenuSeparator = () => <RMenu.Separator className="my-1 h-px bg-rule" />;
export const MenuLabel = ({ children }: { children: ReactNode }) => (
  <RMenu.Label className="px-2.5 pb-1 pt-1.5 text-[12px] text-ink-3">{children}</RMenu.Label>
);

/** A secret or snippet with copy (and reveal for secrets). */
export function CopyField({ value, secret, label, mono = true }: { value: string; secret?: boolean; label?: string; mono?: boolean }) {
  const [shown, setShown] = useState(!secret);
  const [copied, setCopied] = useState(false);
  const display = shown ? value : value.slice(0, 6) + "•".repeat(Math.max(8, Math.min(28, value.length - 10))) + value.slice(-4);
  return (
    <div className="flex min-w-0 items-center gap-1 rounded-[10px] border border-rule bg-[var(--vessel)] py-1 pl-3 pr-1">
      <code className={cx("min-w-0 flex-1 truncate text-[13px]", mono ? "font-mono" : "")} title={shown ? value : undefined}>
        {display}
      </code>
      {secret && (
        <button className="grid size-8 place-items-center rounded-lg text-ink-3 hover:bg-slab-2 hover:text-ink" onClick={() => setShown(!shown)} aria-label={shown ? "Hide" : "Show"}>
          {shown ? <EyeOff className="size-4" /> : <Eye className="size-4" />}
        </button>
      )}
      <button
        className="grid size-8 place-items-center rounded-lg text-ink-3 hover:bg-slab-2 hover:text-ink"
        aria-label={label ? `Copy ${label}` : "Copy"}
        onClick={async () => {
          if (await copy(value)) {
            setCopied(true);
            toast.success(label ? `${label} copied` : "Copied");
            window.setTimeout(() => setCopied(false), 1400);
          }
        }}
      >
        {copied ? <Check className="size-4 text-accent" /> : <Copy className="size-4" />}
      </button>
    </div>
  );
}

export function CodeBlock({ code, label }: { code: string; label?: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="group relative min-w-0">
      <pre className="scroll-thin overflow-x-auto rounded-[12px] border border-rule bg-[var(--vessel)] p-3.5 pr-12 font-mono text-[12.5px] leading-relaxed text-ink">
        {code}
      </pre>
      <button
        onClick={async () => {
          if (await copy(code)) {
            setCopied(true);
            toast.success(label ? `${label} copied` : "Copied");
            window.setTimeout(() => setCopied(false), 1400);
          }
        }}
        className="absolute right-2 top-2 grid size-8 place-items-center rounded-lg border border-rule bg-slab text-ink-2 hover:text-ink"
        aria-label={label ? `Copy ${label}` : "Copy"}
      >
        {copied ? <Check className="size-4 text-accent" /> : <Copy className="size-4" />}
      </button>
    </div>
  );
}

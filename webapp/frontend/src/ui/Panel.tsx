import type { ReactNode } from "react";
import { cx } from "../lib/util";

export function Panel({ title, sub, actions, children, className, bodyClass, id }: {
  title?: ReactNode;
  sub?: ReactNode;
  actions?: ReactNode;
  children: ReactNode;
  className?: string;
  bodyClass?: string;
  id?: string;
}) {
  return (
    <section id={id} className={cx("panel min-w-0", className)}>
      {(title || actions) && (
        <header className="flex min-h-12 flex-wrap items-center gap-x-3 gap-y-1 border-b border-rule px-4 py-2.5">
          <div className="min-w-[9rem] flex-[1_1_9rem]">
            {title && <h2 className="truncate text-[15.5px] font-semibold leading-tight">{title}</h2>}
            {sub && <div className="truncate text-[13px] text-ink-2">{sub}</div>}
          </div>
          {actions && <div className="flex max-w-full shrink-0 items-center gap-1.5">{actions}</div>}
        </header>
      )}
      <div className={cx("p-4", bodyClass)}>{children}</div>
    </section>
  );
}

export function Empty({ icon, title, children, action }: { icon?: ReactNode; title: string; children?: ReactNode; action?: ReactNode }) {
  return (
    <div className="flex flex-col items-center justify-center gap-2 px-6 py-10 text-center">
      {icon && <div className="mb-1 grid size-11 place-items-center rounded-2xl bg-slab-2 text-ink-2">{icon}</div>}
      <div className="text-[15.5px] font-semibold">{title}</div>
      {children && <div className="max-w-[46ch] text-[14px] text-ink-2">{children}</div>}
      {action && <div className="mt-2">{action}</div>}
    </div>
  );
}

export function Stat({ label, value, sub, className }: { label: ReactNode; value: ReactNode; sub?: ReactNode; className?: string }) {
  return (
    <div className={cx("min-w-0", className)}>
      <div className="truncate text-[12.5px] text-ink-2">{label}</div>
      <div className="readout truncate text-[22px] leading-tight">{value}</div>
      {sub && <div className="truncate text-[12.5px] text-ink-3">{sub}</div>}
    </div>
  );
}

export function Kbd({ children }: { children: ReactNode }) {
  return (
    <kbd className="inline-flex h-5 min-w-5 items-center justify-center rounded-md border border-rule bg-slab px-1 font-sans text-[11px] font-semibold text-ink-2 shadow-[0_1px_0_var(--rule)]">
      {children}
    </kbd>
  );
}

export function Skeleton({ className }: { className?: string }) {
  return <div className={cx("animate-pulse rounded-lg bg-slab-2", className)} />;
}

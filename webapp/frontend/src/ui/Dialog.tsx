import { Dialog as D } from "radix-ui";
import { AnimatePresence, motion } from "motion/react";
import { X } from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { create } from "zustand";
import { cx } from "../lib/util";
import { Button } from "./Button";

export function Dialog({ open, onOpenChange, title, description, children, footer, wide }: {
  open: boolean;
  onOpenChange: (o: boolean) => void;
  title: ReactNode;
  description?: ReactNode;
  children?: ReactNode;
  footer?: ReactNode;
  wide?: boolean;
}) {
  return (
    <D.Root open={open} onOpenChange={onOpenChange}>
      <AnimatePresence>
        {open && (
          <D.Portal forceMount>
            <D.Overlay asChild forceMount>
              <motion.div
                className="fixed inset-0 z-50 bg-[rgb(10_14_13/0.42)] backdrop-blur-[2px]"
                initial={{ opacity: 0 }}
                animate={{ opacity: 1 }}
                exit={{ opacity: 0 }}
                transition={{ duration: 0.18 }}
              />
            </D.Overlay>
            <div className="pointer-events-none fixed inset-0 z-50 flex items-end justify-center sm:items-center sm:p-6">
              <D.Content asChild forceMount aria-describedby={description ? undefined : undefined}>
                <motion.div
                  initial={{ opacity: 0, y: 28, scale: 0.98 }}
                  animate={{ opacity: 1, y: 0, scale: 1 }}
                  exit={{ opacity: 0, y: 18, scale: 0.985 }}
                  transition={{ type: "spring", stiffness: 480, damping: 38 }}
                  className={cx(
                    "pointer-events-auto flex max-h-[92dvh] w-full flex-col overflow-hidden border border-rule bg-slab shadow-pop",
                    "rounded-t-[22px] sm:rounded-[18px]",
                    wide ? "sm:max-w-[680px]" : "sm:max-w-[480px]",
                  )}
                >
                  <div className="flex items-start gap-3 px-5 pt-5 pb-3">
                    <div className="min-w-0 flex-1">
                      <D.Title className="text-[19px] font-semibold leading-tight [font-stretch:85%]">{title}</D.Title>
                      {description ? (
                        <D.Description className="mt-1 text-[14px] text-ink-2">{description}</D.Description>
                      ) : (
                        <D.Description className="sr-only">Dialog</D.Description>
                      )}
                    </div>
                    <D.Close className="-mr-1.5 -mt-1 grid size-8 place-items-center rounded-lg text-ink-3 hover:bg-slab-2 hover:text-ink" aria-label="Close">
                      <X className="size-4" />
                    </D.Close>
                  </div>
                  {children && <div className="scroll-thin min-h-0 flex-1 overflow-y-auto px-5 pb-4">{children}</div>}
                  {footer && (
                    <div className="flex flex-wrap items-center justify-end gap-2 border-t border-rule bg-[color-mix(in_oklab,var(--slab),var(--paper)_45%)] px-5 py-3 pb-[max(0.75rem,env(safe-area-inset-bottom))]">
                      {footer}
                    </div>
                  )}
                </motion.div>
              </D.Content>
            </div>
          </D.Portal>
        )}
      </AnimatePresence>
    </D.Root>
  );
}

/** Press and hold to confirm something that is hard to undo. Letting go early cancels. */
export function HoldButton({ label, onConfirm, ms = 1200, variant = "danger", disabled, size = "md" }: {
  label: string;
  onConfirm: () => void;
  ms?: number;
  variant?: "danger" | "primary";
  disabled?: boolean;
  size?: "md" | "lg";
}) {
  const [holding, setHolding] = useState(false);
  const timer = useRef<number | undefined>(undefined);
  const start = () => {
    if (disabled) return;
    setHolding(true);
    timer.current = window.setTimeout(() => {
      setHolding(false);
      onConfirm();
    }, ms);
  };
  const stop = () => {
    window.clearTimeout(timer.current);
    setHolding(false);
  };
  useEffect(() => () => window.clearTimeout(timer.current), []);
  return (
    <button
      type="button"
      disabled={disabled}
      onPointerDown={start}
      onPointerUp={stop}
      onPointerLeave={stop}
      onPointerCancel={stop}
      onKeyDown={(e) => (e.key === " " || e.key === "Enter") && !e.repeat && start()}
      onKeyUp={stop}
      onContextMenu={(e) => e.preventDefault()}
      aria-label={`Press and hold: ${label}`}
      className={cx(
        "relative isolate inline-flex select-none items-center justify-center overflow-hidden px-4 font-semibold [font-stretch:92%] transition-transform active:scale-[0.98] disabled:opacity-45 [touch-action:none]",
        size === "lg" ? "h-11 rounded-[12px] text-[15px]" : "h-9 rounded-[10px] text-[14px]",
        variant === "danger" ? "bg-crit text-white" : "bg-accent text-accent-ink",
      )}
    >
      <span
        className="absolute inset-y-0 left-0 -z-10 bg-[rgb(0_0_0/0.22)]"
        style={{ width: holding ? "100%" : "0%", transition: holding ? `width ${ms}ms linear` : "width 160ms ease-out" }}
      />
      {holding ? "Keep holding…" : `Hold to ${label.toLowerCase()}`}
    </button>
  );
}

// ---------------------------------------------------------------- promise-based confirm
interface ConfirmReq {
  title: string;
  body?: ReactNode;
  confirm: string;
  danger?: boolean;
  resolve: (ok: boolean) => void;
}
const useConfirmStore = create<{ req: ConfirmReq | null; set: (r: ConfirmReq | null) => void }>((set) => ({
  req: null,
  set: (req) => set({ req }),
}));

export function confirmAction(opts: Omit<ConfirmReq, "resolve">): Promise<boolean> {
  return new Promise((resolve) => useConfirmStore.getState().set({ ...opts, resolve }));
}

export function ConfirmHost() {
  const { req, set } = useConfirmStore();
  const [shown, setShown] = useState<ConfirmReq | null>(null);
  useEffect(() => {
    if (req) setShown(req);
  }, [req]);
  const close = (ok: boolean) => {
    req?.resolve(ok);
    set(null);
  };
  const r = req ?? shown;
  return (
    <Dialog
      open={!!req}
      onOpenChange={(o) => !o && close(false)}
      title={r?.title}
      description={typeof r?.body === "string" ? r.body : undefined}
      footer={
        <>
          <Button variant="ghost" onClick={() => close(false)}>
            Cancel
          </Button>
          {r?.danger ? (
            <HoldButton label={r.confirm} onConfirm={() => close(true)} />
          ) : (
            <Button variant="primary" onClick={() => close(true)} autoFocus>
              {r?.confirm}
            </Button>
          )}
        </>
      }
    >
      {r && typeof r.body !== "string" ? r.body : null}
    </Dialog>
  );
}

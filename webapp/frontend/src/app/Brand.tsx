/** The mark: a vessel with a pipe leaving it, on a weathered-copper tile. Also the app icon. */
export function Brand({ size = 30, withName = false }: { size?: number; withName?: boolean }) {
  return (
    <span className="inline-flex items-center gap-2.5">
      <svg width={size} height={size} viewBox="0 0 32 32" aria-hidden className="shrink-0">
        <rect width="32" height="32" rx="8" fill="var(--accent)" />
        <rect x="7" y="6.5" width="11" height="19" rx="3.2" fill="none" stroke="var(--accent-ink)" strokeWidth="1.8" />
        <rect x="9" y="15" width="7" height="8.5" rx="1.4" fill="var(--accent-ink)" opacity="0.9" />
        <path d="M18 19.5h4.5a2 2 0 0 1 2 2V26" fill="none" stroke="var(--accent-ink)" strokeWidth="1.8" strokeLinecap="round" />
        <circle cx="24.5" cy="9.5" r="2.2" fill="var(--accent-ink)" />
      </svg>
      {withName && (
        <span className="leading-none">
          <span className="block text-[16px] font-bold [font-stretch:80%]">atm10-plc</span>
          <span className="block text-[12px] text-ink-2 [font-stretch:90%]">{__DEMO__ ? "Demo, simulated plant" : "Control room"}</span>
        </span>
      )}
    </span>
  );
}

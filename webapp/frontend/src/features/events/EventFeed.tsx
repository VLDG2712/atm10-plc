import { AnimatePresence, motion } from "motion/react";
import { ScrollText } from "lucide-react";
import { Link } from "react-router";
import { clock } from "../../lib/format";
import { useStore } from "../../lib/store";
import { cx } from "../../lib/util";
import { Empty } from "../../ui/Panel";

/** PLC log lines as they arrive, newest first. */
export function EventFeed({ limit = 20, device }: { limit?: number; device?: string }) {
  const feed = useStore((s) => s.feed);
  const devices = useStore((s) => s.devices);
  const items = feed.filter((e) => !device || e.device_id === device).slice(0, limit);
  if (!items.length) return <Empty icon={<ScrollText className="size-5" />} title="No events yet">PLC log lines show up here as they happen.</Empty>;
  return (
    <ol className="divide-y divide-rule">
      <AnimatePresence initial={false}>
        {items.map((e) => {
          const d = e.device_id ? devices[e.device_id] : undefined;
          const loud = /fault|e-stop|lost|missing|refused|failed/i.test(e.text);
          return (
            <motion.li
              key={`${e.device_id}-${e.ts}-${e.text}`}
              layout="position"
              initial={{ opacity: 0, backgroundColor: "var(--accent-soft)" }}
              animate={{ opacity: 1, backgroundColor: "rgba(0,0,0,0)" }}
              transition={{ duration: 1.2 }}
              className="flex items-baseline gap-3 px-4 py-2"
            >
              <span className="tnum w-[62px] shrink-0 text-[12.5px] text-ink-3">{clock(e.ts)}</span>
              <span className={cx("min-w-0 flex-1 text-[13.5px] leading-snug", loud && "text-warn")}>{e.text}</span>
              {!device && d && (
                <Link to={`/devices/${d.id}`} className="hidden shrink-0 text-[12.5px] text-ink-2 hover:text-ink sm:block">{d.name}</Link>
              )}
            </motion.li>
          );
        })}
      </AnimatePresence>
    </ol>
  );
}

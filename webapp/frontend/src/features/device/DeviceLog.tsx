import { useInfiniteQuery } from "@tanstack/react-query";
import { useShallow } from "zustand/react/shallow";
import { useEffect } from "react";
import { get } from "../../lib/api";
import { clock, dateTime } from "../../lib/format";
import { useStore } from "../../lib/store";
import type { Device, DeviceEvent } from "../../lib/types";
import { cx } from "../../lib/util";
import { Button } from "../../ui/Button";
import { Panel } from "../../ui/Panel";

/** The PLC's own event log, with real timestamps from the server. Live lines are added on top. */
export function DeviceLog({ dev, tall }: { dev: Device; tall?: boolean }) {
  const q = useInfiniteQuery({
    queryKey: ["device-events", dev.id],
    initialPageParam: 0 as number,
    queryFn: ({ pageParam }) => get<DeviceEvent[]>(`/api/devices/${dev.id}/events?limit=60${pageParam ? `&before=${pageParam}` : ""}`),
    getNextPageParam: (last) => (last.length === 60 ? last[last.length - 1].ts : undefined),
  });
  const live = useStore(useShallow((s) => s.feed.filter((e) => e.device_id === dev.id)));
  const stored = q.data?.pages.flat() ?? [];
  const newest = stored[0]?.ts ?? 0;
  const items = [...live.filter((e) => e.ts > newest), ...stored];
  useEffect(() => {
    if (dev.connected_at) q.refetch();                // a reconnect usually means a reboot: fetch its first lines
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dev.connected_at]);
  let lastDay = "";
  return (
    <Panel title="Event log" sub="The PLC's own log lines" bodyClass="p-0">
      <ol className={cx("scroll-thin overflow-y-auto", tall ? "max-h-[70vh]" : "max-h-[380px]")}>
        {items.map((e, i) => {
          const day = new Date(e.ts * 1000).toDateString();
          const showDay = day !== lastDay;
          lastDay = day;
          const loud = /fault|e-stop|lost|missing|refused|failed/i.test(e.text);
          return (
            <li key={`${e.ts}-${i}`}>
              {showDay && i > 0 && <div className="sticky top-0 bg-slab px-4 py-1 text-[12px] font-semibold text-ink-3">{dateTime(e.ts).replace(/\s\d\d:\d\d$/, "")}</div>}
              <div className="flex items-baseline gap-3 border-b border-rule px-4 py-1.5 last:border-0">
                <span className="tnum w-[62px] shrink-0 text-[12.5px] text-ink-3">{clock(e.ts)}</span>
                <span className={cx("min-w-0 flex-1 text-[13.5px]", loud && "text-warn")}>{e.text}</span>
              </div>
            </li>
          );
        })}
        {!items.length && !q.isLoading && <li className="px-4 py-6 text-center text-[13.5px] text-ink-2">No log lines yet.</li>}
      </ol>
      {q.hasNextPage && (
        <div className="border-t border-rule p-2 text-center">
          <Button size="sm" variant="ghost" busy={q.isFetchingNextPage} onClick={() => q.fetchNextPage()}>Older lines</Button>
        </div>
      )}
    </Panel>
  );
}

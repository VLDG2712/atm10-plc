import { useMemo, useState } from "react";
import { chemColor } from "../../lib/chem";
import { useHistory, useSeriesList } from "../../lib/history";
import type { Device } from "../../lib/types";
import { cx } from "../../lib/util";
import { Empty, Panel } from "../../ui/Panel";
import { Segmented } from "../../ui/Segmented";
import { Chart, PALETTE, type ChartSeries } from "../trends/Chart";
import { RANGES } from "../trends/ranges";


/** A device's metrics, grouped like its schema groups them. */
export function DeviceTrends({ dev }: { dev: Device }) {
  const all = useSeriesList();
  const [range, setRange] = useState("3600");
  const mine = (all.data ?? []).filter((s) => s.device_id === dev.id);
  const groups = useMemo(() => {
    const g = new Map<string, typeof mine>();
    for (const s of mine) {
      const k = s.group ?? "Other";
      g.set(k, [...(g.get(k) ?? []), s]);
    }
    return [...g.entries()];
  }, [mine]);
  const [group, setGroup] = useState<string | null>(null);
  const active = group ?? groups[0]?.[0] ?? null;
  const lines: ChartSeries[] = (groups.find(([k]) => k === active)?.[1] ?? []).slice(0, 12).map((s, i) => ({
    ...s,
    color: s.tag ? chemColor(s.tag) : PALETTE[i % PALETTE.length],
  }));
  const hist = useHistory(lines.map((l) => l.id), +range, 900, +range <= 3600 ? 10_000 : 60_000);
  const live: Record<number, number> = {};
  for (const l of lines) {
    const v = dev.state?.metrics?.[l.key];
    if (typeof v === "number") live[l.id] = v;
  }
  if (!all.isLoading && !mine.length) {
    return <Empty title="No history yet">This device hasn't sent any numbers to record. Values appear here a few seconds after it does.</Empty>;
  }
  return (
    <Panel
      title="Trends"
      sub={hist.data ? `${hist.data.tier === "raw" ? `every ${hist.data.step} s` : hist.data.tier === "1m" ? "one-minute averages, min–max shaded" : "hourly averages, min–max shaded"}` : undefined}
      actions={<Segmented size="sm" value={range} options={RANGES} onChange={setRange} label="Time range" />}
    >
      <div className="mb-3 flex flex-wrap gap-1.5">
        {groups.map(([k, list]) => (
          <button key={k} onClick={() => setGroup(k)}
            className={cx("h-8 rounded-full px-3 text-[13px] font-semibold transition-colors", k === active ? "bg-ink text-paper" : "bg-slab-2 text-ink-2 hover:text-ink")}>
            {k} <span className="opacity-60">{list.length}</span>
          </button>
        ))}
      </div>
      {lines.length > 0 && <Chart data={hist.data} series={lines} live={live} height={300} span={+range} />}
    </Panel>
  );
}

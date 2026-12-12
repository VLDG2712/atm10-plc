import { Download, Search, X } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { usePageTitle } from "../../app/Shell";
import { chemColor } from "../../lib/chem";
import { useHistory, useSeriesList } from "../../lib/history";
import { useStore } from "../../lib/store";
import type { SeriesInfo } from "../../lib/types";
import { cx } from "../../lib/util";
import { Button } from "../../ui/Button";
import { Empty, Panel } from "../../ui/Panel";
import { Segmented } from "../../ui/Segmented";
import { RANGES } from "./ranges";
import { Chart, PALETTE, type ChartSeries } from "./Chart";
import { load, save } from "../../lib/storage";

const MAX = 8;

function loadSel(): number[] {
  try {
    return JSON.parse(load("atp.trends") ?? "[]");
  } catch {
    return [];
  }
}

export default function TrendsPage() {
  usePageTitle("Trends");
  const all = useSeriesList();
  const devices = useStore((s) => s.devices);
  const [sel, setSel] = useState<number[]>(loadSel);
  const [range, setRange] = useState(() => load("atp.trends.range") ?? "3600");
  const [filter, setFilter] = useState("");

  useEffect(() => {
    if (!sel.length && all.data?.length) {
      const pick = all.data.filter((s) => ["storage", "rate", "fuel.D2", "tank.H2"].includes(s.key)).slice(0, 3);
      setSel((pick.length ? pick : all.data.slice(0, 3)).map((s) => s.id));
    }
  }, [all.data, sel.length]);
  useEffect(() => save("atp.trends", JSON.stringify(sel)), [sel]);
  useEffect(() => save("atp.trends.range", range), [range]);

  const byDevice = useMemo(() => {
    const m = new Map<string, { name: string; removed: boolean; groups: Map<string, SeriesInfo[]> }>();
    for (const s of all.data ?? []) {
      const hay = `${s.device_name} ${s.label ?? ""} ${s.key} ${s.group ?? ""}`.toLowerCase();
      if (filter && !hay.includes(filter.toLowerCase())) continue;
      if (!m.has(s.device_id)) m.set(s.device_id, { name: s.device_name, removed: s.removed, groups: new Map() });
      const g = m.get(s.device_id)!.groups;
      const k = s.group ?? "Other";
      g.set(k, [...(g.get(k) ?? []), s]);
    }
    return [...m.entries()];
  }, [all.data, filter]);

  const lines: ChartSeries[] = sel
    .map((id) => all.data?.find((s) => s.id === id))
    .filter((s): s is SeriesInfo => !!s)
    .map((s, i) => ({ ...s, color: s.tag && s.unit === "%" ? chemColor(s.tag) : PALETTE[i % PALETTE.length] }));
  // tank colours can repeat across devices: fall back to the palette for duplicates
  const seen = new Set<string>();
  lines.forEach((l, i) => {
    if (seen.has(l.color)) l.color = PALETTE[(i + 3) % PALETTE.length];
    seen.add(l.color);
  });

  const hist = useHistory(sel, +range, 1200, +range <= 3600 ? 10_000 : 60_000);
  const live: Record<number, number> = {};
  for (const l of lines) {
    const v = devices[l.device_id]?.state?.metrics?.[l.key];
    if (typeof v === "number") live[l.id] = v;
  }
  const toggle = (id: number) => setSel((s) => (s.includes(id) ? s.filter((x) => x !== id) : s.length >= MAX ? s : [...s, id]));
  const csv = `/api/history.csv?ids=${sel.join(",")}&from=${Math.floor(Date.now() / 1000 - +range)}`;

  return (
    <div className="flex flex-col gap-5">
      <div>
        <h1 className="text-[30px] font-semibold leading-tight">Trends</h1>
        <p className="text-[15px] text-ink-2">Everything the PLCs report is recorded: every few seconds for two days, then as minute and hour averages.</p>
      </div>
      <div className="grid gap-5 lg:grid-cols-[300px_minmax(0,1fr)]">
        <Panel title="Values" sub={`${sel.length} of ${MAX} picked`} bodyClass="p-0" className="order-2 lg:order-none lg:sticky lg:top-20 lg:max-h-[calc(100dvh-7rem)] lg:overflow-hidden lg:flex lg:flex-col">
          <div className="border-b border-rule p-2">
            <label className="flex h-9 items-center gap-2 rounded-[10px] bg-slab-2 px-3">
              <Search className="size-4 text-ink-3" />
              <input value={filter} onChange={(e) => setFilter(e.target.value)} placeholder="Filter" className="min-w-0 flex-1 bg-transparent text-[14px] outline-none" />
              {filter && <button onClick={() => setFilter("")} aria-label="Clear filter"><X className="size-4 text-ink-3" /></button>}
            </label>
          </div>
          <div className="scroll-thin max-h-[42vh] overflow-y-auto p-2 lg:max-h-none lg:flex-1">
            {byDevice.map(([id, d]) => (
              <div key={id} className="mb-3">
                <div className={cx("px-2 pb-1 text-[13px] font-semibold", d.removed && "text-ink-3")}>{d.name}</div>
                {[...d.groups.entries()].map(([g, list]) => (
                  <div key={g} className="mb-1">
                    <div className="px-2 text-[12px] text-ink-3">{g}</div>
                    {list.map((s) => {
                      const on = sel.includes(s.id);
                      const color = lines.find((l) => l.id === s.id)?.color;
                      return (
                        <button key={s.id} onClick={() => toggle(s.id)} disabled={!on && sel.length >= MAX}
                          className={cx("flex h-8 w-full items-center gap-2 rounded-lg px-2 text-left text-[13.5px] transition-colors disabled:opacity-40", on ? "bg-slab-2" : "hover:bg-slab-2")}>
                          <span className={cx("size-3 shrink-0 rounded-[4px] border", on ? "border-transparent" : "border-rule-2")} style={on ? { background: color } : undefined} />
                          <span className="truncate">{s.label ?? s.key}</span>
                          {s.unit && <span className="ml-auto shrink-0 text-[12px] text-ink-3">{s.unit}</span>}
                        </button>
                      );
                    })}
                  </div>
                ))}
              </div>
            ))}
            {!byDevice.length && !all.isLoading && <p className="p-3 text-[13.5px] text-ink-2">Nothing recorded yet.</p>}
          </div>
        </Panel>
        <Panel
          className="order-1 lg:order-none"
          title={lines.length ? lines.map((l) => l.label ?? l.key).slice(0, 3).join(", ") + (lines.length > 3 ? ` and ${lines.length - 3} more` : "") : "Pick values to plot"}
          sub={hist.data ? (hist.data.tier === "raw" ? `Every ${hist.data.step} s` : hist.data.tier === "1m" ? "One-minute averages, min to max shaded" : "Hourly averages, min to max shaded") : undefined}
          actions={
            <>
              <Segmented size="sm" value={range} onChange={setRange} options={RANGES} label="Time range" />
              {sel.length > 0 && !__DEMO__ && <a href={csv}><Button size="sm" variant="ghost" icon={<Download className="size-4" />} aria-label="Download CSV" /></a>}
            </>
          }
        >
          {lines.length ? <Chart data={hist.data} series={lines} live={live} height={420} span={+range} /> : <Empty title="No values picked">Pick up to {MAX} values; drag across the chart to zoom, double-click to zoom out.</Empty>}
        </Panel>
      </div>
    </div>
  );
}

import uPlot from "uplot";
import "uplot/dist/uPlot.min.css";
import { useEffect, useMemo, useRef, useState } from "react";
import { dateTime, metricText } from "../../lib/format";
import { usePrefs } from "../../lib/theme";
import type { HistoryResult, SeriesInfo } from "../../lib/types";

export interface ChartSeries extends SeriesInfo {
  color: string;
}

const css = (name: string) => getComputedStyle(document.documentElement).getPropertyValue(name).trim();

function scaled(v: number | null | undefined, s: ChartSeries) {
  if (v == null) return null;
  if (s.kind === "temp") {
    const u = usePrefs.getState().temp;
    return u === "K" ? v : u === "F" ? (v - 273.15) * 1.8 + 32 : v - 273.15;
  }
  return v * (s.scale ?? 1);
}

function unitOf(s: ChartSeries) {
  if (s.kind === "temp") return { C: "°C", K: "K", F: "°F" }[usePrefs.getState().temp];
  if (s.kind === "bool") return "on/off";
  return s.unit || "";
}

/** History chart: shared time axis, one y axis per unit (up to two), min–max bands on rolled-up data. */
/** `span`: the picked time range in seconds; the axis always covers all of it, so missing data shows as a gap. */
export function Chart({ data, series, height = 320, live, span }: { data?: HistoryResult; series: ChartSeries[]; height?: number; live?: Record<number, number>; span?: number }) {
  const box = useRef<HTMLDivElement>(null);
  const plot = useRef<uPlot | null>(null);
  const theme = usePrefs((p) => p.resolved);
  const temp = usePrefs((p) => p.temp);
  const [cursor, setCursor] = useState<number | null>(null);

  const units = useMemo(() => [...new Set(series.map(unitOf))].slice(0, 2), [series, temp]);

  const aligned = useMemo(() => {
    if (!data) return null;
    const t = [...data.t];
    const cols: (number | null)[][] = [];
    for (const s of series) {
      const raw = data.series[String(s.id)];
      const v = (raw?.v ?? []).map((x) => scaled(x, s));
      cols.push(v);
      if (data.tier !== "raw") {
        cols.push((raw?.min ?? []).map((x) => scaled(x, s)));
        cols.push((raw?.max ?? []).map((x) => scaled(x, s)));
      }
    }
    // a gap in the data (server or game was down) stays a gap instead of a straight line across it
    const gt: number[] = [];
    const gc: (number | null)[][] = cols.map(() => []);
    for (let i = 0; i < t.length; i++) {
      if (i > 0 && t[i] - t[i - 1] > data.step * 3) {
        gt.push(t[i - 1] + data.step);
        gc.forEach((c) => c.push(null));
      }
      gt.push(t[i]);
      cols.forEach((c, k) => gc[k].push(c[i] ?? null));
    }
    // live tail: newest reading from the websocket, so the chart reaches "now"
    if (live && data.tier === "raw" && gt.length) {
      const now = Math.floor(Date.now() / 1000);
      if (now - gt[gt.length - 1] >= data.step) {
        gt.push(now);
        series.forEach((s, i) => gc[i].push(scaled(live[s.id], s)));
        gc.forEach((c) => c.length < gt.length && c.push(null));
      }
    }
    if (span) {
      const start = Math.floor(Date.now() / 1000) - span;
      if (!gt.length || gt[0] > start + data.step) {
        gt.unshift(start);
        gc.forEach((c) => c.unshift(null));
      }
    }
    return [gt, ...gc] as uPlot.AlignedData;
  }, [data, series, live, temp, span]);

  useEffect(() => {
    if (!box.current || !aligned) return;
    const ink2 = css("--ink-2");
    const rule = css("--rule");
    const bands: uPlot.Band[] = [];
    const sers: uPlot.Series[] = [{}];
    series.forEach((s) => {
      const scale = units.indexOf(unitOf(s)) === 1 ? "u1" : "u0";
      sers.push({ label: s.label ?? s.key, stroke: s.color, width: 2, scale, spanGaps: false, points: { show: false } });
      if (data && data.tier !== "raw") {
        const idx = sers.length - 1;
        sers.push({ stroke: "transparent", scale, points: { show: false } }, { stroke: "transparent", scale, points: { show: false } });
        bands.push({ series: [idx + 2, idx + 1], fill: s.color + "26" });
      }
    });
    const axis = (scale: string, side: 1 | 3, label: string): uPlot.Axis => ({
      scale, side, stroke: ink2, grid: { stroke: rule, width: 1 }, ticks: { stroke: rule, width: 1 }, size: 54,
      label: label || undefined, labelSize: 18, labelFont: "12px Saira Variable, sans-serif", font: "12px Saira Variable, sans-serif",
    });
    const opts: uPlot.Options = {
      width: box.current.clientWidth,
      height,
      series: sers,
      bands,
      scales: { x: { time: true }, u0: { auto: true }, u1: { auto: true } },
      axes: [
        {
          stroke: ink2, grid: { stroke: rule, width: 1 }, ticks: { stroke: rule, width: 1 }, font: "12px Saira Variable, sans-serif",
          values: (u, splits) => {
            const span = (u.scales.x.max ?? 0) - (u.scales.x.min ?? 0);
            return splits.map((v) => {
              const d = new Date(v * 1000);
              const hm = d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", ...(span < 600 ? { second: "2-digit" } : {}), hourCycle: "h23" });
              if (span > 3 * 86400) return d.toLocaleDateString([], { day: "numeric", month: "short" });
              if (span > 20 * 3600) return `${d.toLocaleDateString([], { weekday: "short" })} ${hm}`;
              return hm;
            });
          },
        },
        axis("u0", 3, units[0] ?? ""),
        ...(units[1] !== undefined ? [axis("u1", 1, units[1])] : []),
      ],
      legend: { show: false },
      cursor: { drag: { x: true, y: false }, points: { size: 7 } },
      hooks: { setCursor: [(u) => setCursor(u.cursor.idx ?? null)] },
    };
    plot.current?.destroy();
    plot.current = new uPlot(opts, aligned, box.current);
    const ro = new ResizeObserver(() => box.current && plot.current?.setSize({ width: box.current.clientWidth, height }));
    ro.observe(box.current);
    return () => {
      ro.disconnect();
      plot.current?.destroy();
      plot.current = null;
    };
    // rebuild when the set of lines, theme or units change; data updates go through setData below
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [series.map((s) => `${s.id}${s.color}`).join(), theme, units.join(), height, data?.tier, temp]);

  useEffect(() => {
    if (plot.current && aligned) plot.current.setData(aligned);
  }, [aligned]);

  const idx = cursor ?? (aligned ? aligned[0].length - 1 : -1);
  const stride = data && data.tier !== "raw" ? 3 : 1;
  return (
    <div>
      <div ref={box} className="w-full" style={{ minHeight: height }} />
      <div className="mt-2 flex flex-wrap gap-x-5 gap-y-1.5 px-1">
        {series.map((s, i) => {
          const v = aligned && idx >= 0 ? (aligned[1 + i * stride] as (number | null)[])[idx] : null;
          return (
            <span key={s.id} className="inline-flex items-center gap-2 text-[13px]">
              <span className="h-[3px] w-4 rounded-full" style={{ background: s.color }} />
              <span className="text-ink-2">{s.device_name}:</span>
              <span>{s.label ?? s.key}</span>
              <span className="readout text-[14px]">{v == null ? "–" : metricText(v, { unit: s.kind === "temp" ? unitOf(s) : s.unit, digits: s.digits, kind: s.kind === "bool" ? "bool" : undefined })}</span>
            </span>
          );
        })}
        {aligned && cursor != null && <span className="ml-auto text-[12.5px] text-ink-3">{dateTime(aligned[0][cursor] as number)}</span>}
      </div>
    </div>
  );
}

export const PALETTE = ["#2f8f7b", "#5d8fd8", "#d9963b", "#b57be0", "#d9707f", "#6cc3b5", "#c9b13f", "#8ea0b8"];

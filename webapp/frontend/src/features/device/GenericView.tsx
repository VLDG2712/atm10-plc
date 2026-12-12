import { Slider } from "radix-ui";
import { useEffect, useState } from "react";
import { chemColor } from "../../lib/chem";
import { useCommands } from "../../lib/commands";
import { isNum, metricText, pct } from "../../lib/format";
import { usePrefs } from "../../lib/theme";
import type { Device, Widget } from "../../lib/types";
import { cx, getPath, list } from "../../lib/util";
import { Button } from "../../ui/Button";
import { Tip } from "../../ui/Field";
import { Bar, Formula, Vessel } from "../../ui/Instruments";
import { Panel } from "../../ui/Panel";
import { Pill } from "../../ui/Pill";
import { Segmented } from "../../ui/Segmented";
import { DeviceLog } from "./DeviceLog";

/** Pages built from what a device says about itself (schema.widgets), for PLCs the app has never seen. */
export function GenericView({ dev }: { dev: Device }) {
  const widgets = dev.schema?.widgets ?? [];
  const small = widgets.filter((w) => ["status", "stat", "bar", "buttons", "segmented", "slider"].includes(w.w));
  const big = widgets.filter((w) => !small.includes(w) && w.w !== "log");
  return (
    <div className="grid gap-5">
      {!widgets.length && (
        <Panel>
          <p className="text-[14px] text-ink-2">
            This device doesn't describe a page. Add <code className="font-mono text-[13px]">widgets</code> to its schema (see PROTOCOL.md); its
            metrics are still recorded under Trends.
          </p>
        </Panel>
      )}
      {small.length > 0 && (
        <div className="grid grid-cols-[repeat(auto-fill,minmax(220px,1fr))] gap-3">
          {small.map((w, i) => (
            <div key={i} className="rounded-[14px] border border-rule bg-slab p-3.5">
              <W w={w} dev={dev} />
            </div>
          ))}
        </div>
      )}
      {big.map((w, i) => (
        <Panel key={i} title={w.label ?? undefined}>
          <W w={w} dev={dev} />
        </Panel>
      ))}
      <DeviceLog dev={dev} />
    </div>
  );
}

function W({ w, dev }: { w: Widget; dev: Device }) {
  const s = dev.state ?? {};
  const v = getPath(s, w.path);
  const unit = usePrefs((p) => p.temp);
  const { run, why, isBusy } = useCommands(dev);
  const a = w as any;
  switch (w.w) {
    case "status": {
      const okValue = a.ok === undefined ? true : a.ok;
      const ok = v === okValue;
      const text = ok ? a.ok_text ?? "OK" : a.bad_text_path ? String(getPath(s, a.bad_text_path) ?? "") || a.bad_text || "Not OK" : a.bad_text ?? String(v ?? "–");
      return (
        <div>
          <div className="text-[13px] text-ink-2">{w.label}</div>
          <div className="mt-1.5"><Pill tone={!dev.online ? "off" : ok ? "ok" : "warn"}>{dev.online ? text : "No data"}</Pill></div>
        </div>
      );
    }
    case "stat":
      return (
        <div>
          <div className="text-[13px] text-ink-2">{w.label}</div>
          <div className="readout mt-0.5 text-[28px] leading-tight">{metricText(v, a, unit)}</div>
        </div>
      );
    case "bar": {
      const min = a.min ?? 0;
      const max = a.max ?? 1;
      return (
        <div>
          <div className="flex items-baseline justify-between"><span className="text-[13px] text-ink-2">{w.label}</span><span className="readout text-[18px]">{metricText(v, a, unit)}</span></div>
          <Bar value={v} min={min} max={max} className="mt-2" />
        </div>
      );
    }
    case "kv":
      return (
        <dl className="grid grid-cols-[auto_1fr] gap-x-6 gap-y-1.5 text-[14px]">
          {list<any>(a.items).map((it, i) => (
            <div key={i} className="contents">
              <dt className="text-ink-2">{it.label}</dt>
              <dd className="tnum text-right">{isNum(getPath(s, it.path)) ? metricText(getPath(s, it.path), it, unit) : String(getPath(s, it.path) ?? "–")}</dd>
            </div>
          ))}
        </dl>
      );
    case "tanks":
      return (
        <div className="flex flex-wrap gap-4">
          {list<any>(v).map((t) => (
            <div key={t.tag} className="flex flex-col items-center">
              <Vessel level={t.level} color={chemColor(t.tag, t.chem)} ok={t.status === undefined || t.status === "OK"} w={46} h={92} />
              <Formula tag={String(t.tag)} className="mt-1 text-[14px] font-bold" />
              <span className="readout text-[16px]">{pct(t.level)}</span>
            </div>
          ))}
        </div>
      );
    case "table": {
      const rows = list<any>(v);
      const cols = list<any>(a.cols);
      const rc = a.row_cmd;
      return (
        <div className="scroll-thin overflow-x-auto">
          <table className="w-full text-left text-[14px]">
            <thead><tr className="text-[12.5px] text-ink-2">{cols.map((c) => <th key={c.key} className="px-2 py-1.5 font-normal">{c.label ?? c.key}</th>)}{rc && <th className="px-2 py-1.5 font-normal">{rc.arg}</th>}</tr></thead>
            <tbody>
              {rows.map((r, i) => (
                <tr key={i} className="border-t border-rule">
                  {cols.map((c) => (
                    <td key={c.key} className="px-2 py-2">
                      {c.kind === "badge" ? <Pill>{String(r[c.key] ?? "–")}</Pill> : c.kind === "pct" ? pct(r[c.key]) : String(r[c.key] ?? "–")}
                    </td>
                  ))}
                  {rc && (
                    <td className="px-2 py-2">
                      <Segmented size="sm" value={String(getPath(r, rc.path) ?? "")} options={list<string>(rc.values).map((x) => ({ value: x, label: x }))}
                        disabled={!!why(rc.cmd)} busy={isBusy(rc.cmd)} onChange={(x) => run(rc.cmd, { [rc.index_arg]: i + 1, [rc.arg]: x })} />
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      );
    }
    case "buttons":
      return (
        <div className="flex flex-wrap gap-2">
          {list<string>(a.cmds).map((id) => {
            const spec = dev.schema?.commands.find((c) => c.id === id);
            if (!spec) return null;
            return (
              <Tip key={id} content={why(id)}>
                <span><Button variant={spec.danger ? "quiet-danger" : "secondary"} disabled={!!why(id)} busy={isBusy(id)} onClick={() => run(id)}>{spec.label}</Button></span>
              </Tip>
            );
          })}
        </div>
      );
    case "segmented":
      return (
        <div>
          <div className="mb-2 text-[13px] text-ink-2">{w.label}</div>
          <Segmented value={String(v ?? "")} options={list<string>(a.values).map((x) => ({ value: x, label: x }))} disabled={!!why(a.cmd)}
            busy={isBusy(a.cmd)} onChange={(x) => run(a.cmd, { [a.arg]: x })} />
        </div>
      );
    case "slider":
      return <SliderWidget w={a} dev={dev} value={v} />;
    case "log":
      return <DeviceLog dev={dev} />;
    default:
      return <pre className="font-mono text-[12px] text-ink-3">{JSON.stringify(w)}</pre>;
  }
}

function SliderWidget({ w, dev, value }: { w: any; dev: Device; value: unknown }) {
  const { run, why, isBusy } = useCommands(dev);
  const [v, setV] = useState<number>(isNum(value) ? value : w.min ?? 0);
  const [dirty, setDirty] = useState(false);
  useEffect(() => {
    if (!dirty && isNum(value)) setV(value);
  }, [value, dirty]);
  return (
    <div>
      <div className="flex items-baseline justify-between"><span className="text-[13px] text-ink-2">{w.label}</span><span className="readout text-[18px]">{v}{w.unit ? ` ${w.unit}` : ""}</span></div>
      <Slider.Root className="relative mt-2 flex h-6 touch-none items-center" min={w.min ?? 0} max={w.max ?? 100} step={w.step ?? 1} value={[v]}
        disabled={!!why(w.cmd)} onValueChange={([x]) => { setV(x); setDirty(true); }} aria-label={w.label}>
        <Slider.Track className="relative h-2 flex-1 overflow-hidden rounded-full bg-well"><Slider.Range className="absolute h-full bg-accent" /></Slider.Track>
        <Slider.Thumb className="block size-5 rounded-full border-2 border-accent bg-slab" />
      </Slider.Root>
      <div className="mt-2 flex justify-end">
        <Button size="sm" variant={dirty ? "primary" : "secondary"} disabled={!dirty || !!why(w.cmd)} busy={isBusy(w.cmd)}
          onClick={async () => (await run(w.cmd, { [w.arg]: v })) && setDirty(false)} className={cx(!dirty && "opacity-60")}>Set</Button>
      </div>
    </div>
  );
}

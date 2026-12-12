import { useState } from "react";
import { useCommands } from "../../lib/commands";
import type { Device } from "../../lib/types";
import { list } from "../../lib/util";
import { Button } from "../../ui/Button";

/** START/STOP levels for one machine, with the PLC's own rules checked before sending. */
export function LimitsEditor({ chem, index, onDone }: { chem: Device; index: number; onDone: () => void }) {
  const m = list<any>(chem.state?.machines)[index] ?? {};
  const [lo, setLo] = useState(Math.round((m.low ?? 0.3) * 100));
  const [hi, setHi] = useState(Math.round((m.high ?? 0.9) * 100));
  const { run, isBusy } = useCommands(chem);
  const problem =
    lo < 1 || hi > 99 ? "Use 1 % to 99 %." : hi - lo < 5 ? "Stop must be at least 5 % above start." : null;
  const field = (v: number, set: (n: number) => void, label: string) => (
    <label className="flex flex-col gap-1">
      <span className="text-[12px] text-ink-2">{label}</span>
      <span className="flex items-center rounded-[9px] border border-rule bg-[var(--vessel)] pr-2 focus-within:border-[var(--accent-line)]">
        <input type="number" min={1} max={99} value={v} onChange={(e) => set(Number(e.target.value))}
          className="tnum h-9 w-full min-w-0 bg-transparent px-2.5 text-[15px] outline-none" />
        <span className="text-ink-3">%</span>
      </span>
    </label>
  );
  return (
    <div>
      <div className="grid grid-cols-2 gap-2">
        {field(lo, setLo, "Start below")}
        {field(hi, setHi, "Stop above")}
      </div>
      <div className="mt-2 min-h-5 text-[12.5px] text-warn">{problem}</div>
      <div className="mt-1 flex justify-end gap-2">
        <Button size="sm" variant="ghost" onClick={onDone}>Cancel</Button>
        <Button size="sm" variant="primary" disabled={!!problem} busy={isBusy("set_limits")}
          onClick={async () => {
            if (await run("set_limits", { machine: index + 1, low: lo / 100, high: hi / 100 })) onDone();
          }}>
          Apply
        </Button>
      </div>
    </div>
  );
}

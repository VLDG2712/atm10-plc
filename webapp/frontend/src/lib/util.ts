import { clsx, type ClassValue } from "clsx";
import { useEffect, useState } from "react";

export const cx = (...c: ClassValue[]) => clsx(c);

/** CC writes an empty Lua table as {}: treat anything that isn't a list as an empty one */
export function list<T = any>(x: unknown): T[] {
  return Array.isArray(x) ? (x as T[]) : [];
}

export function getPath(obj: unknown, path?: string): any {
  if (!path) return obj;
  let cur: any = obj;
  for (const part of path.split(".")) {
    if (cur == null) return undefined;
    cur = Array.isArray(cur) ? cur[Number(part)] : cur[part];
  }
  return cur;
}

export function copy(text: string): Promise<boolean> {
  if (navigator.clipboard?.writeText) {
    return navigator.clipboard.writeText(text).then(
      () => true,
      () => fallbackCopy(text),
    );
  }
  return Promise.resolve(fallbackCopy(text));
}

function fallbackCopy(text: string): boolean {
  const ta = document.createElement("textarea");
  ta.value = text;
  ta.style.position = "fixed";
  ta.style.opacity = "0";
  document.body.appendChild(ta);
  ta.select();
  let ok = false;
  try {
    ok = document.execCommand("copy");
  } catch {
    ok = false;
  }
  ta.remove();
  return ok;
}

/** a clock that ticks, so "12 s ago" labels stay true */
export function useNow(ms = 1000) {
  const [now, setNow] = useState(() => Date.now() / 1000);
  useEffect(() => {
    const t = window.setInterval(() => setNow(Date.now() / 1000), ms);
    return () => window.clearInterval(t);
  }, [ms]);
  return now;
}

export function useMedia(query: string) {
  const [m, setM] = useState(() => window.matchMedia(query).matches);
  useEffect(() => {
    const mq = window.matchMedia(query);
    const on = () => setM(mq.matches);
    mq.addEventListener("change", on);
    return () => mq.removeEventListener("change", on);
  }, [query]);
  return m;
}

export function roleLabel(role: string): string {
  return (
    { "chem-plc": "Chemical plant PLC", "fusion-plc": "Fusion reactor PLC", celestial: "Celestial station", "item-farm": "Item farm PLC", custom: "Custom device" }[
      role
    ] ?? role
  );
}

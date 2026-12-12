import { create } from "zustand";

export type ThemePref = "system" | "light" | "dark";
export type MotionPref = "system" | "full" | "reduced";
export type TempUnit = "C" | "K" | "F";

function read<T extends string>(key: string, fallback: T): T {
  try {
    return (localStorage.getItem(key) as T) || fallback;
  } catch {
    return fallback;
  }
}
function write(key: string, v: string) {
  try {
    localStorage.setItem(key, v);
  } catch {
    /* private mode */
  }
}

const mql = typeof window !== "undefined" ? window.matchMedia("(prefers-color-scheme: dark)") : null;
const resolve = (p: ThemePref): "light" | "dark" => (p === "system" ? (mql?.matches ? "dark" : "light") : p);

interface Prefs {
  theme: ThemePref;
  resolved: "light" | "dark";
  motion: MotionPref;
  temp: TempUnit;
  setTheme: (p: ThemePref, origin?: { x: number; y: number }) => void;
  setMotion: (m: MotionPref) => void;
  setTemp: (u: TempUnit) => void;
}

/** What theme-init.js put on the page (it may have kept a theme the embedding page chose). */
function initialResolved(): "light" | "dark" {
  const t = typeof document !== "undefined" ? document.documentElement.dataset.theme : undefined;
  return t === "dark" || t === "light" ? t : resolve(read<ThemePref>("atp.theme", "system"));
}

export const usePrefs = create<Prefs>((set) => ({
  theme: read<ThemePref>("atp.theme", "system"),
  resolved: initialResolved(),
  motion: read<MotionPref>("atp.motion", "system"),
  temp: read<TempUnit>("atp.temp", "C"),
  setTheme: (theme, origin) => {
    write("atp.theme", theme);
    const next = resolve(theme);
    set({ theme });
    applyResolved(next, origin);
    set({ resolved: next });
  },
  setMotion: (motion) => {
    write("atp.motion", motion);
    if (motion === "reduced") document.documentElement.dataset.motion = "reduced";
    else delete document.documentElement.dataset.motion;
    set({ motion });
  },
  setTemp: (temp) => {
    write("atp.temp", temp);
    set({ temp });
  },
}));

export function reducedMotion(): boolean {
  const m = usePrefs.getState().motion;
  if (m === "reduced") return true;
  if (m === "full") return false;
  return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

/** Switch themes with a circular reveal that starts where the person clicked. */
function applyResolved(next: "light" | "dark", origin?: { x: number; y: number }) {
  const root = document.documentElement;
  if (root.dataset.theme === next) return;
  const doc = document as Document & { startViewTransition?: (cb: () => void) => { ready: Promise<void> } };
  const swap = () => {
    root.dataset.theme = next;
    document.querySelectorAll('meta[name="theme-color"]').forEach((m) =>
      m.setAttribute("content", next === "dark" ? "#16181C" : "#E7EAE6"),
    );
  };
  if (!doc.startViewTransition || !origin || reducedMotion()) {
    swap();
    return;
  }
  const { x, y } = origin;
  const r = Math.hypot(Math.max(x, innerWidth - x), Math.max(y, innerHeight - y));
  const t = doc.startViewTransition(swap);
  t.ready
    .then(() => {
      root.animate(
        { clipPath: [`circle(0px at ${x}px ${y}px)`, `circle(${r}px at ${x}px ${y}px)`] },
        { duration: 560, easing: "cubic-bezier(.22,.8,.2,1)", pseudoElement: "::view-transition-new(root)" },
      );
    })
    .catch(() => {});
}

mql?.addEventListener("change", () => {
  const { theme } = usePrefs.getState();
  if (theme === "system") {
    const next = resolve("system");
    applyResolved(next);
    usePrefs.setState({ resolved: next });
  }
});

// an embedding page (or another tab's script) may switch data-theme itself: follow it
if (typeof MutationObserver !== "undefined" && typeof document !== "undefined") {
  new MutationObserver(() => {
    const t = document.documentElement.dataset.theme;
    if ((t === "light" || t === "dark") && usePrefs.getState().resolved !== t) usePrefs.setState({ resolved: t });
  }).observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });
}

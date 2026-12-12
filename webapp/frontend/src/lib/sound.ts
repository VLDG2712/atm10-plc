/** Optional alarm chime (Settings > Notifications). Two short tones; critical alarms ring three times. */
let ctx: AudioContext | null = null;

export function soundEnabled() {
  try {
    return localStorage.getItem("atp.sound") === "on";
  } catch {
    return false;
  }
}

export function setSoundEnabled(on: boolean) {
  try {
    localStorage.setItem("atp.sound", on ? "on" : "off");
  } catch {
    /* private mode */
  }
  if (on) alarmSound("warning", true);
}

export function alarmSound(kind: "warning" | "critical", force = false) {
  if (!force && !soundEnabled()) return;
  try {
    ctx = ctx || new AudioContext();
    const t0 = ctx.currentTime + 0.02;
    const rings = kind === "critical" ? 3 : 1;
    for (let r = 0; r < rings; r++) {
      [880, 660].forEach((f, i) => {
        const o = ctx!.createOscillator();
        const g = ctx!.createGain();
        o.type = "sine";
        o.frequency.value = f;
        const start = t0 + r * 0.55 + i * 0.17;
        g.gain.setValueAtTime(0.0001, start);
        g.gain.exponentialRampToValueAtTime(0.18, start + 0.02);
        g.gain.exponentialRampToValueAtTime(0.0001, start + 0.16);
        o.connect(g).connect(ctx!.destination);
        o.start(start);
        o.stop(start + 0.18);
      });
    }
  } catch {
    /* no audio */
  }
}

// Chem plant web HMI — talks to /ws/ui. All PLC strings are inserted with textContent (never as HTML).
"use strict";
const $ = (id) => document.getElementById(id);
const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text !== undefined) e.textContent = text; return e; };
const arr = (x) => Array.isArray(x) ? x : [];          // CC serialises empty lists as {}

let ws, state = null, online = false, remote = true, refSeq = 1, backoff = 1000;
const pending = new Map();

// ---------------------------------------------------------------- theme + tabs
function setTheme(t) { document.documentElement.dataset.theme = t; try { localStorage.setItem("theme", t); } catch (e) {} }
try { setTheme(localStorage.getItem("theme") || "smooth_stone"); } catch (e) { setTheme("smooth_stone"); }
$("themeBtn").onclick = () => setTheme(document.documentElement.dataset.theme === "deepslate" ? "smooth_stone" : "deepslate");
document.querySelectorAll("nav button").forEach((b) => b.onclick = () => {
  document.querySelectorAll("nav button").forEach((x) => x.classList.toggle("active", x === b));
  document.querySelectorAll(".page").forEach((p) => p.classList.toggle("active", p.id === "page-" + b.dataset.page));
});

// ---------------------------------------------------------------- helpers
function fmtAmount(n) {
  if (typeof n !== "number") return "-";
  const u = [[1e9, "G"], [1e6, "M"], [1e3, "k"]];
  for (const [v, s] of u) if (n >= v) return (n / v).toPrecision(3) + s;
  return String(Math.floor(n));
}
const pct = (f) => (typeof f === "number" ? (f * 100).toFixed(1) + "%" : "--.-%");
function toast(msg, ok) {
  const t = $("toast"); t.textContent = msg; t.className = "show " + (ok ? "ok" : "bad");
  clearTimeout(toast.timer); toast.timer = setTimeout(() => t.className = "", 4000);
}
function send(cmd) {
  if (!ws || ws.readyState !== 1) return toast("Not connected to the server", false);
  const ref = refSeq++;
  pending.set(ref, cmd);
  ws.send(JSON.stringify({ type: "cmd", ref, ...cmd }));
}

// ---------------------------------------------------------------- buttons
$("btnReset").onclick = () => send({ cmd: "reset" });
$("btnAllOff").onclick = () => { if (confirm("Switch ALL machines to OFF?")) send({ cmd: "all_off" }); };

// ---------------------------------------------------------------- rendering
const tankEls = new Map();
function renderTanks(tanks) {
  const box = $("tanks");
  const tags = tanks.map((t) => t.tag).join(",");
  if (box.dataset.tags !== tags) {           // (re)build when the tank list changes
    box.replaceChildren(); tankEls.clear(); box.dataset.tags = tags;
    for (const t of tanks) {
      const card = el("div", "tank");
      const fill = el("div", "fill"), bar = el("div", "bar"); bar.append(fill);
      const parts = { tag: el("div", "tag", t.tag), name: el("div", "name", t.name || ""), bar, fill,
                      pct: el("div", "pct", "--.-%"), amt: el("div", "amt", ""), sig: el("span", "badge nosig", "NO SIG") };
      card.append(parts.tag, parts.name, bar, parts.pct, parts.amt, parts.sig);
      box.append(card); tankEls.set(t.tag, parts);
    }
  }
  for (const t of tanks) {
    const p = tankEls.get(t.tag); if (!p) continue;
    const ok = t.status === "OK";
    p.fill.style.height = ok ? Math.max(0, Math.min(1, t.level)) * 100 + "%" : "0%";
    p.pct.textContent = ok ? pct(t.level) : "--.-%";
    p.amt.textContent = ok ? fmtAmount(t.amount) + " mB" : "";
    const map = { OK: ["OK", "ok"], LOST: ["LOST", "warn"], FAULT: ["FAULT", "bad"], NONE: ["NO SIG", "nosig"] };
    const [txt, cls] = map[t.status] || ["?", "idle"];
    p.sig.textContent = txt; p.sig.className = "badge " + cls;
    p.bar.title = t.chem || "";
  }
  // start/stop marks of the machines that fill each tank
  for (const p of tankEls.values()) p.bar.querySelectorAll(".mark").forEach((m) => m.remove());
  for (const m of arr(state && state.machines)) for (const tag of arr(m.tags)) {
    const p = tankEls.get(tag); if (!p) continue;
    for (const v of [m.low, m.high]) if (typeof v === "number") {
      const mk = el("div", "mark"); mk.style.bottom = v * 100 + "%"; mk.title = (v === m.low ? "START " : "STOP ") + pct(v); p.bar.append(mk);
    }
  }
}

function renderMachines(machines) {
  const body = $("machines");
  if (body.children.length !== machines.length) {
    body.replaceChildren();
    machines.forEach((m, i) => {
      const tr = el("tr");
      const modes = el("td", "modes");
      for (const mode of ["AUTO", "OFF", "HAND"]) {
        const b = el("button", "", mode); b.dataset.mode = mode;
        b.onclick = () => {
          if (mode === "HAND" && !confirm(`HAND runs "${machines[i].name}" regardless of tank level (stops at overflow limit). Continue?`)) return;
          send({ cmd: "set_mode", machine: i + 1, mode });
        };
        modes.append(b);
      }
      tr.append(el("td", "name"), el("td", "state"), modes, el("td", "sp"), el("td", "why"));
      body.append(tr);
    });
  }
  machines.forEach((m, i) => {
    const tr = body.children[i];
    tr.querySelector(".name").textContent = m.name;
    const st = tr.querySelector(".state"); st.replaceChildren();
    const cls = { RUN: "ok", STOP: "idle", BLOCKED: "warn", OFF: "off" }[m.state] || "idle";
    st.append(el("span", "badge " + cls, m.state || "-"));
    tr.querySelectorAll(".modes button").forEach((b) => {
      b.className = b.dataset.mode === m.mode ? "sel-" + m.mode : "";
      b.disabled = !online || !remote;
    });
    tr.querySelector(".sp").textContent = `${Math.round(m.low * 100)}% / ${Math.round(m.high * 100)}%`;
    tr.querySelector(".why").textContent = m.why || "";
  });
}

function render() {
  document.body.classList.toggle("plc-offline", !online);
  $("plcconn").className = "led " + (online ? "on" : "offc");
  if (!state) return;
  const plc = state.plc || {};
  remote = plc.remote !== false;
  document.body.classList.toggle("remote-off", !remote);
  const sys = $("sys");
  sys.textContent = plc.fault ? "FAULT" : "SYSTEM OK"; sys.className = "badge " + (plc.fault ? "bad" : "ok");
  $("estop").className = "led " + (plc.estop_ok ? "dark" : "alarm");
  document.body.classList.toggle("estop", plc.estop_ok === false);
  $("faulttxt").textContent = plc.fault ? "FAULT: " + (plc.fault_text || "") : "";
  $("btnReset").disabled = $("btnAllOff").disabled = !online || !remote;
  renderTanks(arr(state.tanks));
  renderMachines(arr(state.machines));
  $("log").textContent = arr(state.log).join("\n");
  $("diagPlc").textContent =
    `channel ${plc.channel}   scan ${(+plc.scan_ms || 0).toFixed(1)} ms (max ${(+plc.scan_max || 0).toFixed(1)})   ` +
    `messages ${plc.msgs}   uptime ${Math.floor(plc.uptime || 0)} s\n` +
    `remote control ${remote ? "ENABLED" : "DISABLED"}   HAND overflow stop ${pct(plc.hh)}   signal timeout ${plc.stale_s} s`;
  $("diagTanks").textContent = arr(state.tanks).map((t) =>
    `${(t.tag + "      ").slice(0, 7)} ${t.status.padEnd(6)} ${pct(t.level).padStart(7)}  ${fmtAmount(t.amount).padStart(6)} / ${fmtAmount(t.cap).padEnd(6)}` +
    `  age ${(+t.age || 0).toFixed(1)}s  ${t.chem || ""}`).join("\n");
}

function renderAudit(list) {
  const body = $("audit"); body.replaceChildren();
  for (const a of arr(list)) {
    const tr = el("tr");
    const res = a.ok === null ? "sent..." : (a.ok ? "OK " : "FAILED ") + (a.result || "");
    tr.append(el("td", "", new Date(a.t * 1000).toLocaleTimeString()), el("td", "", a.ip), el("td", "", a.cmd),
              el("td", "", res));
    tr.lastChild.style.color = a.ok === false ? "var(--red)" : "";
    body.append(tr);
  }
}

// ---------------------------------------------------------------- websocket
// pulse the DATA LED: proves fresh PLC data is arriving, not just an open page
function heartbeat() {
  const h = $("hb"); h.classList.add("beat");
  clearTimeout(heartbeat.t); heartbeat.t = setTimeout(() => h.classList.remove("beat"), 120);
}

function connect() {
  ws = new WebSocket((location.protocol === "https:" ? "wss://" : "ws://") + location.host + "/ws/ui");
  ws.onopen = () => { backoff = 1000; $("conn").className = "led on"; };
  ws.onclose = (ev) => {
    $("conn").className = "led offc"; online = false; render();
    if (ev.code === 4401) { location.href = "/login"; return; }
    setTimeout(connect, backoff); backoff = Math.min(backoff * 2, 15000);
  };
  ws.onmessage = (ev) => {
    let m; try { m = JSON.parse(ev.data); } catch (e) { return; }
    if (m.type === "state") {
      online = !!m.plc_online; if (m.data) state = m.data; render();
      if (online && m.data) heartbeat();
    }
    else if (m.type === "audit") renderAudit(m.audit);
    else if (m.type === "ack") {
      const cmd = pending.get(m.ref); pending.delete(m.ref);
      toast((m.ok ? "Done: " : "Refused: ") + (m.msg || (cmd && cmd.cmd) || ""), m.ok);
    }
  };
}
connect();

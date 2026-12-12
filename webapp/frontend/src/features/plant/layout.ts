/** Lays out the plant as a process flow diagram, straight from the PLC's own configuration:
 *  machines fill tanks (their `tags`), take from tanks (their `needs`), the fusion reactor burns
 *  its fuel tanks. Columns follow the flow (longest path), order inside a column is chosen to keep
 *  pipes from crossing, and pipes are routed orthogonally through the gaps with their own lanes.
 *  The same layout runs left-to-right (desktop) or top-to-bottom (phone). */

export type NodeKind = "machine" | "tank" | "reactor";

export interface LNode {
  id: string;
  kind: NodeKind;
  rank: number;
  order: number;
  along: number; // size in the flow direction
  across: number; // size across it
  p: number; // position along the flow (left / top edge)
  s: number; // position across the flow
  x: number;
  y: number;
  w: number;
  h: number;
  ref: any;
}

export interface LEdge {
  id: string;
  from: string;
  to: string;
  tag: string; // the chemical in this pipe
  d: string;
  len: number;
}

export interface Layout {
  nodes: LNode[];
  edges: LEdge[];
  width: number;
  height: number;
  vertical: boolean;
}

export interface MimicTank { tag: string; name?: string }
export interface MimicMachine { name: string; tags: string[]; needs: { tag: string }[] }
export interface MimicReactor { id: string; fuel: string[] }

interface Sizes { machine: [number, number]; tank: [number, number]; reactor: [number, number]; gap: number; sep: number; pad: number }

const H_SIZES: Sizes = { machine: [148, 66], tank: [70, 130], reactor: [136, 136], gap: 58, sep: 16, pad: 18 };
const V_SIZES: Sizes = { machine: [56, 104], tank: [96, 50], reactor: [104, 104], gap: 44, sep: 10, pad: 10 };

/** where the vessel sits inside a tank node (desktop: labels below it; phone: labels inside it) */
export const TANK_GEOM = { h: { x: 10, w: 50, h: 92 }, v: { x: 0, w: 50, h: 96 } };

export function layoutPlant(tanks: MimicTank[], machines: MimicMachine[], reactors: MimicReactor[], vertical: boolean): Layout {
  const S = vertical ? V_SIZES : H_SIZES;
  const tankSet = new Set(tanks.map((t) => t.tag));
  const nodes = new Map<string, LNode>();
  const mk = (id: string, kind: NodeKind, ref: any): LNode => {
    const [along, across] = S[kind];
    const n: LNode = { id, kind, rank: 0, order: 0, along, across, p: 0, s: 0, x: 0, y: 0, w: 0, h: 0, ref };
    nodes.set(id, n);
    return n;
  };
  tanks.forEach((t) => mk(`T:${t.tag}`, "tank", t));
  machines.forEach((m, i) => mk(`M:${i}`, "machine", { ...m, index: i }));
  reactors.forEach((r) => mk(`R:${r.id}`, "reactor", r));

  const raw: { from: string; to: string; tag: string }[] = [];
  machines.forEach((m, i) => {
    for (const n of m.needs) if (tankSet.has(n.tag)) raw.push({ from: `T:${n.tag}`, to: `M:${i}`, tag: n.tag });
    for (const t of m.tags) if (tankSet.has(t)) raw.push({ from: `M:${i}`, to: `T:${t}`, tag: t });
  });
  reactors.forEach((r) => {
    for (const f of r.fuel) if (tankSet.has(f)) raw.push({ from: `T:${f}`, to: `R:${r.id}`, tag: f });
  });

  // ranks: longest path from the sources (cycles are cut where they close)
  const preds = new Map<string, string[]>();
  const succs = new Map<string, string[]>();
  for (const id of nodes.keys()) {
    preds.set(id, []);
    succs.set(id, []);
  }
  for (const e of raw) {
    preds.get(e.to)!.push(e.from);
    succs.get(e.from)!.push(e.to);
  }
  const rank = new Map<string, number>();
  const visiting = new Set<string>();
  const rankOf = (id: string): number => {
    if (rank.has(id)) return rank.get(id)!;
    if (visiting.has(id)) return 0;
    visiting.add(id);
    const ps = preds.get(id)!;
    const r = ps.length ? Math.max(...ps.map(rankOf)) + 1 : 0;
    visiting.delete(id);
    rank.set(id, r);
    return r;
  };
  for (const id of nodes.keys()) nodes.get(id)!.rank = rankOf(id);
  // a tank nobody fills sits next to the first machine that takes from it
  for (const n of nodes.values()) {
    if (n.kind === "tank" && preds.get(n.id)!.length === 0 && succs.get(n.id)!.length) {
      n.rank = Math.max(0, Math.min(...succs.get(n.id)!.map((s) => nodes.get(s)!.rank)) - 1);
    }
  }

  const maxRank = Math.max(0, ...[...nodes.values()].map((n) => n.rank));
  const cols: LNode[][] = Array.from({ length: maxRank + 1 }, () => []);
  for (const n of nodes.values()) cols[n.rank].push(n);
  cols.forEach((c) => c.forEach((n, i) => (n.order = i)));

  // order inside columns: barycenter sweeps, then swap neighbours while that removes crossings
  const bary = (n: LNode, dir: "in" | "out") => {
    const nb = (dir === "in" ? preds : succs).get(n.id)!.map((id) => nodes.get(id)!);
    if (!nb.length) return n.order;
    return nb.reduce((a, b) => a + b.order, 0) / nb.length;
  };
  for (let it = 0; it < 8; it++) {
    const down = it % 2 === 0;
    const seq = down ? cols.slice(1) : cols.slice(0, -1).reverse();
    for (const c of seq) {
      const scored = c.map((n) => ({ n, b: bary(n, down ? "in" : "out") }));
      scored.sort((a, b) => a.b - b.b || a.n.order - b.n.order);
      scored.forEach((x, i) => (x.n.order = i));
      c.sort((a, b) => a.order - b.order);
    }
  }
  const crossings = () => {
    let k = 0;
    for (let i = 0; i < raw.length; i++) {
      const a1 = nodes.get(raw[i].from)!, b1 = nodes.get(raw[i].to)!;
      for (let j = i + 1; j < raw.length; j++) {
        const a2 = nodes.get(raw[j].from)!, b2 = nodes.get(raw[j].to)!;
        if (a1.rank !== a2.rank || b1.rank !== b2.rank) continue;
        if ((a1.order - a2.order) * (b1.order - b2.order) < 0) k++;
      }
    }
    return k;
  };
  let best = crossings();
  for (let pass = 0; pass < 6 && best > 0; pass++) {
    let improved = false;
    for (const c of cols) {
      for (let i = 0; i + 1 < c.length; i++) {
        [c[i].order, c[i + 1].order] = [c[i + 1].order, c[i].order];
        const k = crossings();
        if (k < best) {
          best = k;
          improved = true;
          [c[i], c[i + 1]] = [c[i + 1], c[i]];
        } else {
          [c[i].order, c[i + 1].order] = [c[i + 1].order, c[i].order];
        }
      }
    }
    if (!improved) break;
  }

  // positions along the flow: each column is as wide as its widest node
  const colAlong = cols.map((c) => Math.max(...c.map((n) => n.along), 0));
  let p = S.pad;
  const colP: number[] = [];
  colAlong.forEach((w, i) => {
    colP[i] = p;
    p += w + (i < cols.length - 1 ? S.gap : 0);
  });
  const totalAlong = p + S.pad;

  // across: each column is placed so nodes sit as close as possible to where their pipes come from,
  // keeping order and spacing (pool-adjacent-violators: overlapping nodes form blocks centred on
  // the mean of what their members want). Chains end up straight, shared sources centre their outputs.
  const center = (n: LNode) => n.s + n.across / 2;
  const place = (c: LNode[], want: (n: LNode) => number | null) => {
    if (!c.length) return;
    const targets = c.map((n, i) => {
      const w = want(n);
      return w == null ? (i ? c[i - 1].s + c[i - 1].across + S.sep : c[0].s) : w - n.across / 2;
    });
    type Block = { start: number; end: number; sum: number; count: number; offs: number[]; size: number };
    const blocks: Block[] = [];
    c.forEach((n, i) => {
      blocks.push({ start: i, end: i, sum: targets[i], count: 1, offs: [0], size: n.across });
      while (blocks.length > 1) {
        const b = blocks[blocks.length - 1];
        const a = blocks[blocks.length - 2];
        const aPos = a.sum / a.count;
        const bPos = b.sum / b.count;
        if (aPos + a.size + S.sep <= bPos + 1e-6) break;
        const shift = a.size + S.sep;
        const merged: Block = {
          start: a.start, end: b.end, count: a.count + b.count, size: a.size + S.sep + b.size,
          sum: a.sum + b.sum - shift * b.count, offs: [...a.offs, ...b.offs.map((o) => o + shift)],
        };
        blocks.splice(blocks.length - 2, 2, merged);
      }
    });
    for (const b of blocks) {
      const pos = b.sum / b.count;
      for (let i = b.start; i <= b.end; i++) c[i].s = pos + b.offs[i - b.start];
    }
  };
  const avg = (ids: string[]) => (ids.length ? ids.reduce((a, id) => a + center(nodes.get(id)!), 0) / ids.length : null);
  // start: every column stacked from 0
  cols.forEach((c) => {
    let s0 = 0;
    for (const n of c) {
      n.s = s0;
      s0 += n.across + S.sep;
    }
  });
  for (let it = 0; it < 4; it++) {
    for (let r = 1; r < cols.length; r++) place(cols[r], (n) => avg(preds.get(n.id)!));
    for (let r = cols.length - 2; r >= 0; r--) {
      place(cols[r], (n) => {
        const a = avg(succs.get(n.id)!);
        const b = avg(preds.get(n.id)!);
        return a == null ? b : b == null ? a : (a + b) / 2;
      });
    }
  }
  for (let r = 1; r < cols.length; r++) place(cols[r], (n) => avg(preds.get(n.id)!));
  const all = [...nodes.values()];
  const minS = Math.min(...all.map((n) => n.s));
  all.forEach((n) => (n.s += S.pad - minS));
  const totalAcross = Math.max(...all.map((n) => n.s + n.across), 0) + S.pad;

  // centre nodes in their column along the flow
  for (const n of all) n.p = colP[n.rank] + (colAlong[n.rank] - n.along) / 2;
  for (const n of all) {
    if (vertical) {
      n.x = n.s;
      n.y = n.p;
      n.w = n.across;
      n.h = n.along;
    } else {
      n.x = n.p;
      n.y = n.s;
      n.w = n.along;
      n.h = n.across;
    }
  }

  // ports: where pipes meet a node; several pipes on one side are spread out
  const g = vertical ? TANK_GEOM.v : TANK_GEOM.h;
  const inP = (n: LNode) => (n.kind === "tank" ? n.p + (vertical ? 0 : g.x) : n.kind === "reactor" && !vertical ? n.p + 22 : n.p);
  const outP = (n: LNode) => (n.kind === "tank" ? (vertical ? n.p + n.along : n.p + g.x + g.w) : n.p + n.along);
  const baseS = (n: LNode) =>
    n.kind === "tank" ? n.s + (vertical ? n.across / 2 : g.h / 2) : n.kind === "reactor" && !vertical ? n.s + 46 : center(n);
  const room = (n: LNode) => (n.kind === "tank" ? (vertical ? n.across * 0.5 : g.h * 0.55) : n.across * 0.55);
  const outs = new Map<string, typeof raw>();
  const ins = new Map<string, typeof raw>();
  for (const e of raw) {
    if (!outs.has(e.from)) outs.set(e.from, []);
    if (!ins.has(e.to)) ins.set(e.to, []);
    outs.get(e.from)!.push(e);
    ins.get(e.to)!.push(e);
  }
  const portS = (n: LNode, list: typeof raw, e: (typeof raw)[number], key: "to" | "from") => {
    const sorted = [...list].sort((a, b) => center(nodes.get(a[key])!) - center(nodes.get(b[key])!));
    const i = sorted.indexOf(e);
    const spread = Math.min(room(n), (sorted.length - 1) * 12);
    const base = baseS(n);
    return sorted.length > 1 ? base - spread / 2 + (spread * i) / (sorted.length - 1) : base;
  };

  // lanes: every gap between two columns gets one vertical (or horizontal) lane per pipe
  const byGap = new Map<number, (typeof raw)[number][]>();
  for (const e of raw) {
    const rk = nodes.get(e.from)!.rank;
    if (!byGap.has(rk)) byGap.set(rk, []);
    byGap.get(rk)!.push(e);
  }
  const laneP = new Map<(typeof raw)[number], number>();
  for (const [gi, list] of byGap) {
    const start = colP[gi] + colAlong[gi];
    const width = S.gap;
    const sorted = [...list].sort((a, b) => {
      const ya = portS(nodes.get(a.from)!, outs.get(a.from)!, a, "to");
      const yb = portS(nodes.get(b.from)!, outs.get(b.from)!, b, "to");
      const ta = portS(nodes.get(a.to)!, ins.get(a.to)!, a, "from");
      const tb = portS(nodes.get(b.to)!, ins.get(b.to)!, b, "from");
      // pipes going "up" take the early lanes, going "down" the late ones: fewer crossings
      return (ta - ya) - (tb - yb) || ya - yb;
    });
    sorted.forEach((e, i) => laneP.set(e, start + (width * (i + 1)) / (sorted.length + 1)));
  }

  const pt = (pp: number, ss: number) => (vertical ? `${ss.toFixed(1)},${pp.toFixed(1)}` : `${pp.toFixed(1)},${ss.toFixed(1)}`);
  const edges: LEdge[] = raw.map((e, i) => {
    const a = nodes.get(e.from)!;
    const b = nodes.get(e.to)!;
    const p1 = outP(a);
    const p2 = inP(b);
    const s1 = portS(a, outs.get(e.from)!, e, "to");
    const s2 = portS(b, ins.get(e.to)!, e, "from");
    const pm = laneP.get(e) ?? (p1 + p2) / 2;
    let d: string;
    let len: number;
    if (Math.abs(s2 - s1) < 0.5) {
      d = `M${pt(p1, s1)} L${pt(p2, s2)}`;
      len = Math.abs(p2 - p1);
    } else {
      const dir = Math.sign(s2 - s1);
      const r = Math.max(0, Math.min(9, Math.abs(s2 - s1) / 2, pm - p1, p2 - pm));
      d = `M${pt(p1, s1)} L${pt(pm - r, s1)} Q${pt(pm, s1)} ${pt(pm, s1 + dir * r)} L${pt(pm, s2 - dir * r)} Q${pt(pm, s2)} ${pt(pm + r, s2)} L${pt(p2, s2)}`;
      len = Math.abs(pm - p1) + Math.abs(s2 - s1) + Math.abs(p2 - pm);
    }
    return { id: `${e.from}>${e.to}#${i}`, from: e.from, to: e.to, tag: e.tag, d, len };
  });

  return {
    nodes: all,
    edges,
    width: vertical ? totalAcross : totalAlong,
    height: vertical ? totalAlong : totalAcross,
    vertical,
  };
}

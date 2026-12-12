/** Process media: the only saturated colours on screen besides alarms. Tuned from Mekanism's own
 *  chemical colours so a tank in the browser looks like the one in the game, but readable on both themes. */
const BY_ID: Record<string, string> = {
  "mekanism:hydrogen": "#8fd0e3",
  "mekanism:oxygen": "#5ea8e6",
  "mekanism:chlorine": "#c4d65a",
  "mekanism:sodium": "#a9b6c4",
  "mekanism:hydrogen_chloride": "#68cbbd",
  "mekanism:sulfuric_acid": "#c2ad3d",
  "mekanism:hydrofluoric_acid": "#a490d9",
  "mekanism:uranium_hexafluoride": "#82a35a",
  "mekanism:deuterium": "#e07580",
  "mekanism:tritium": "#5cc89a",
  "mekanism:steam": "#c9ced3",
  "mekanism:brine": "#d8cfb4",
  "mekanism:lithium": "#d3d9e0",
  "mekanism:ethene": "#e8b4d0",
  "mekanism:sulfur_dioxide": "#b3a06a",
  "mekanism:sulfur_trioxide": "#9fa463",
  "mekanism:heavy_water": "#7fa1d6",
  "minecraft:water": "#4f86e3",
  "minecraft:lava": "#e46a2b",
};

const BY_TAG: Record<string, string> = {
  H2: BY_ID["mekanism:hydrogen"],
  O2: BY_ID["mekanism:oxygen"],
  CL2: BY_ID["mekanism:chlorine"],
  NA: BY_ID["mekanism:sodium"],
  HCL: BY_ID["mekanism:hydrogen_chloride"],
  H2SO4: BY_ID["mekanism:sulfuric_acid"],
  HF: BY_ID["mekanism:hydrofluoric_acid"],
  UF6: BY_ID["mekanism:uranium_hexafluoride"],
  D2: BY_ID["mekanism:deuterium"],
  T2: BY_ID["mekanism:tritium"],
  H2O: BY_ID["minecraft:water"],
  D2O: BY_ID["mekanism:heavy_water"],
};

const SPARE = ["#e39b5b", "#69a7d8", "#b58ad6", "#d9c55a", "#6cc3b5", "#e07a9a", "#9cb86a", "#d68f6a"];

export function chemColor(tag?: string | null, chem?: string | null): string {
  if (chem && BY_ID[chem]) return BY_ID[chem];
  const t = (tag || "").toUpperCase();
  if (BY_TAG[t]) return BY_TAG[t];
  let h = 0;
  for (const ch of `${t}${chem || ""}`) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return SPARE[h % SPARE.length];
}

/** "H2SO4" -> ["H", "2", "SO", "4"] as text/subscript runs; "CL2" -> Cl₂, "NA" -> Na */
const PRETTY: Record<string, string> = { CL2: "Cl2", NA: "Na", HCL: "HCl", LI: "Li", NAOH: "NaOH", UF6: "UF6" };

export function formulaRuns(tag: string): { text: string; sub: boolean }[] {
  const t = PRETTY[tag.toUpperCase()] ?? tag;
  const runs: { text: string; sub: boolean }[] = [];
  for (const m of t.matchAll(/(\d+)|(\D+)/g)) {
    if (m[1]) runs.push({ text: m[1], sub: runs.length > 0 });
    else runs.push({ text: m[2], sub: false });
  }
  return runs;
}

export function chemName(chem?: string | null): string | null {
  if (!chem) return null;
  const id = chem.split(":")[1] ?? chem;
  return id.replace(/_/g, " ").replace(/^\w/, (c) => c.toUpperCase());
}

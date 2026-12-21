/**
 * Part names carry the models they fit: "Oil Filter - (Volkswagen Polo, Volkswagen Vento)".
 * Used by the Parts Catalogue and the Inventory Master on save, and by their forms for the preview.
 */

/** Same cap as the part name field, so a saved name can always be edited and saved again. */
export const PART_NAME_MAX = 160;

const MODELS_GROUP = /^([\s\S]*\S)\s+-\s+\(([^()]*)\)$/;
const MORE = /^\+\d+ more$/;

/**
 * The name without the models group added on save. The group is dropped only when every entry in
 * it is a known model label (or "+N more"), so a name like "Brake pads - (front)" stays as typed.
 */
export function basePartName(name: string, knownLabels: ReadonlySet<string>): string {
  const trimmed = name.trim();
  const match = MODELS_GROUP.exec(trimmed);
  if (!match) return trimmed;
  const entries = match[2]!.split(",").map((s) => s.trim());
  return entries.every((e) => knownLabels.has(e) || MORE.test(e)) ? match[1]!.trim() : trimmed;
}

/**
 * "Oil Filter" + [Volkswagen Vento, Volkswagen Polo] → "Oil Filter - (Volkswagen Polo, Volkswagen Vento)".
 * Models are sorted; those that don't fit in PART_NAME_MAX become "+N more". No models (a universal part): the name alone.
 */
export function partNameWithModels(name: string, modelLabels: readonly string[], knownLabels: ReadonlySet<string>): string {
  const base = basePartName(name, knownLabels);
  const labels = [...new Set(modelLabels.map((l) => l.trim()).filter(Boolean))].sort((a, b) => a.localeCompare(b, "en"));
  for (let shown = labels.length; shown >= 0 && labels.length > 0; shown--) {
    const rest = labels.length - shown;
    const entries = rest ? [...labels.slice(0, shown), `+${rest} more`] : labels;
    const full = `${base} - (${entries.join(", ")})`;
    if (full.length <= PART_NAME_MAX) return full;
  }
  return base;
}

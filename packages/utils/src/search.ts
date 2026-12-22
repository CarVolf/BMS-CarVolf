/*
 * Matching for search boxes over a list already in the browser (catalogue pickers). Every typed
 * word must be in the item: "oil filter" finds Oil Filter, never Engine Oil. A word matches from
 * the start of a word ("fil" finds Filter, "oil" doesn't find Coil); one with a digit matches
 * anywhere in a code, punctuation ignored ("1102" and "sw1102" find BP-SW-1102, "5w30" finds 5W-30).
 */

const NOT_WORD = /[^\p{L}\p{M}\p{N}]+/gu;

function wordFound(word: string, parts: readonly string[], codes: readonly string[]): boolean {
  if (/\p{N}/u.test(word)) {
    const code = word.replace(NOT_WORD, "");
    return codes.some((c) => c.includes(code));
  }
  return word.split(NOT_WORD).filter(Boolean).every((w) => {
    // "filters" also finds Filter.
    const singular = w.length > 3 && w.endsWith("s") ? w.slice(0, -1) : w;
    return parts.some((p) => p.startsWith(w) || p === singular);
  });
}

/** Whether every word of `query` is in `text`. An empty query matches everything. */
export function matchesSearch(text: string, query: string): boolean {
  const lower = text.toLowerCase();
  const parts = lower.split(NOT_WORD).filter(Boolean);
  const codes = lower.split(/\s+/).map((t) => t.replace(NOT_WORD, "")).filter(Boolean);
  return query.toLowerCase().split(/\s+/).filter(Boolean).every((w) => wordFound(w, parts, codes));
}

/** 0 when it doesn't match; otherwise higher for a name that starts with the query, then a match in the name, then in the details. */
export function searchRank(name: string, details: string, query: string): number {
  if (!matchesSearch(`${name} ${details}`, query)) return 0;
  if (name.toLowerCase().startsWith(query.trim().toLowerCase())) return 1;
  return matchesSearch(name, query) ? 0.8 : 0.5;
}

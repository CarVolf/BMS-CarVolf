/** A symbol shown in place of a word (∞ for "Infinite"); screen readers still get the word. */
export function SymbolLabel({ symbol, label }: { symbol: string; label: string }) {
  return (
    <span title={label}>
      <span aria-hidden className="text-base leading-none">
        {symbol}
      </span>
      <span className="sr-only">{label}</span>
    </span>
  );
}

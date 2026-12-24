import { SymbolLabel } from "@bms-carvolf/ui/symbol-label";
import { CYCLE_LABELS, CYCLE_SYMBOLS, type BillingCycle } from "@bms-carvolf/core/features/subscription/rules";

/** A billing cycle on screen: "Monthly", "Yearly" or ∞. Plain-text messages use CYCLE_LABELS. */
export function CycleLabel({ cycle }: { cycle: BillingCycle }) {
  const symbol = CYCLE_SYMBOLS[cycle];
  return symbol ? <SymbolLabel symbol={symbol} label={CYCLE_LABELS[cycle]} /> : CYCLE_LABELS[cycle];
}

"use client";

import { useMemo, useState, type ReactNode } from "react";
import { Button } from "@bms-carvolf/ui/button";
import { formatPricePaise } from "@bms-carvolf/utils/format";
import { canFilter, hiddenMatches, isPlaced, pickerParts, type CarFit, type PartFitment } from "@bms-carvolf/core/features/job-sheets/fitment";
import { stockLabel, type StockOption } from "@bms-carvolf/core/features/inventory/parts/stock-helpers";
import { formatQty } from "@bms-carvolf/core/lib/quantity";

/*
 * The part pickers' vehicle filter (rules in core job-sheets/fitment.ts): the parts that fit the
 * document's car and universal parts, with Show All Parts under the list for a part the data
 * doesn't link to this car yet. Parts already on the document always stay listed. While a search
 * matches hidden parts, the footer says so, so an in-stock part isn't added as an outside part.
 */

type PickerPart = PartFitment & StockOption & { id: string; name: string; partNumber: string; brand: string | null; unit: string; sellingPrice: number; fits: string };

/** The detail line under a part's name: part number, the cars it fits, brand, price, stock. */
export function partSub(p: PickerPart): string {
  return [p.partNumber, p.fits, p.brand, formatPricePaise(p.sellingPrice), stockLabel(p, (q) => formatQty(q, p.unit))].filter(Boolean).join(" · ");
}

/** `parts`: the ones the picker may list (active, or already on the document). */
export function usePartFit<P extends PickerPart>(
  parts: readonly P[],
  car: CarFit | null | undefined,
  keep: readonly string[] = [],
): { shown: P[]; footer: ((query: string) => ReactNode) | undefined } {
  const [showAll, setShowAll] = useState(false);
  const keepKey = keep.join(",");
  const keepSet = useMemo(() => new Set(keepKey.split(",").filter(Boolean)), [keepKey]);
  const shown = useMemo(() => pickerParts(parts, car, { showAll, keep: keepSet }), [parts, car, showAll, keepSet]);
  const hidden = useMemo(() => parts.length - pickerParts(parts, car, { keep: keepSet }).length, [parts, car, keepSet]);
  if (!canFilter(car)) return { shown, footer: undefined };

  const listed = isPlaced(car) ? "Parts for this car and universal parts." : "This car's make isn't in the Vehicle Master, so only universal parts are listed.";
  const footer = (query: string) => {
    const matching = showAll ? 0 : hiddenMatches(parts, car, query, keepSet);
    const note = showAll
      ? "All parts in inventory."
      : matching > 0
        ? `${matching} more ${matching === 1 ? "part matches" : "parts match"} but ${matching === 1 ? "isn't" : "aren't"} listed for this car.`
        : hidden > 0
          ? `${listed} ${hidden} more in inventory.`
          : listed;
    return (
      <div className="flex items-center justify-between gap-3 px-3 py-2">
        <span className={matching > 0 ? "text-xs text-foreground" : "text-xs text-muted-foreground"}>{note}</span>
        {(showAll || hidden > 0) && (
          // Inside the open list: the click flips the filter and the list stays open.
          <Button type="button" variant="ghost" size="sm" className="shrink-0" onClick={() => setShowAll((v) => !v)}>
            {showAll ? "Show Fitting Parts" : "Show All Parts"}
          </Button>
        )}
      </div>
    );
  };
  return { shown, footer };
}

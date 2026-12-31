"use client";

import { SelectInput } from "@/components/forms/fields";
import { setCarSize } from "@bms-carvolf/core/features/job-sheets/actions";
import { CAR_SIZE_LABELS, CAR_SIZES, type CarSize } from "@bms-carvolf/core/features/services/car-size";
import { useSheetAction } from "./sheet-actions";

/** The size services are priced for on this car. Changing it reprices what's added next, not lines already on the card. */
export function CarSizeSelect({ woId, size, suggested, editable }: { woId: string; size: CarSize | null; suggested: boolean; editable: boolean }) {
  const { pending, run } = useSheetAction();
  const hint = !size ? "Not known. Services use their base price until it's set." : suggested ? "Suggested from the car model." : null;
  return (
    <div className="mx-4 mb-4 flex flex-wrap items-center gap-x-3 gap-y-1 text-sm">
      <span className="text-muted-foreground">Car Size</span>
      {editable ? (
        <div className="w-44">
          <SelectInput
            aria-label="Car Size"
            value={size ?? ""}
            disabled={pending}
            options={[...(size ? [] : [{ value: "", label: "Choose size" }]), ...CAR_SIZES.map((s) => ({ value: s, label: CAR_SIZE_LABELS[s] }))]}
            onChange={(v) => {
              if (v && v !== size) run(() => setCarSize(woId, v));
            }}
          />
        </div>
      ) : (
        <span className="font-medium">{size ? CAR_SIZE_LABELS[size] : "Not set"}</span>
      )}
      {hint && <span className="text-xs text-muted-foreground">{hint}</span>}
    </div>
  );
}

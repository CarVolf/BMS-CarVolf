"use client";

import { ImageSlot } from "@/components/forms/image-slot";
import { IMAGE_TYPES, UPLOAD_MAX_BYTES } from "@bms-carvolf/core/lib/images";
import { removeGarageImage, uploadGarageImage } from "@bms-carvolf/core/features/garage-profile/image-actions";

/** Garage Profile → icon. Without its own, the garage shows CarVolf's default icon. */
export function GarageImagesPanel({ icon, defaultIcon, canEdit }: { icon: string | null; defaultIcon: string | null; canEdit: boolean }) {
  return (
    <div className="max-w-[176px]">
      <ImageSlot
        title="Garage Icon"
        hint="Printed at the top of invoices, job cards and other documents. PNG, JPG or WebP; larger images are reduced to 256 KB."
        current={icon ?? defaultIcon}
        custom={Boolean(icon)}
        shape="icon"
        types={IMAGE_TYPES}
        maxBytes={UPLOAD_MAX_BYTES}
        canEdit={canEdit}
        upload={(form) => {
          form.set("kind", "icon");
          return uploadGarageImage(form);
        }}
        remove={() => removeGarageImage("icon")}
      />
    </div>
  );
}

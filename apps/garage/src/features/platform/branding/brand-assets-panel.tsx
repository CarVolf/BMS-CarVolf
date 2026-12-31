"use client";

import { ImageSlot } from "@/components/forms/image-slot";
import { BRAND_IMAGE_TYPES, IMAGE_TYPES, UPLOAD_MAX_BYTES } from "@bms-carvolf/core/lib/images";
import { BRAND_ASSET_LABELS, BRAND_ASSET_SLOTS, DEFAULT_GARAGE_COVER, type BrandAssets, type BrandAssetSlot } from "@bms-carvolf/core/features/platform/branding/assets";
import { removeBrandAsset, uploadBrandAsset } from "@bms-carvolf/core/features/platform/branding/assets-actions";

/** Built-in artwork shown when a slot has no upload. */
const BUILT_IN: Record<BrandAssetSlot, string | null> = {
  brandLogoLight: "/brand/carvolf-logo.svg",
  brandLogoDark: "/brand/carvolf-logo-white.svg",
  garageIcon: "/brand/carvolf-logo.svg",
  garageCover: DEFAULT_GARAGE_COVER,
};

/** Console → Branding → Brand Assets. Editable by a Super Admin only. */
export function BrandAssetsPanel({ assets, canEdit }: { assets: BrandAssets; canEdit: boolean }) {
  return (
    <div className="grid gap-5 sm:grid-cols-2">
      {BRAND_ASSET_SLOTS.map((slot) => {
        const brand = slot === "brandLogoLight" || slot === "brandLogoDark";
        return (
          <ImageSlot
            key={slot}
            title={BRAND_ASSET_LABELS[slot].title}
            hint={BRAND_ASSET_LABELS[slot].hint}
            current={assets[slot] ?? BUILT_IN[slot]}
            custom={Boolean(assets[slot])}
            shape={slot === "garageCover" ? "cover" : slot === "garageIcon" ? "icon" : "logo"}
            dark={slot === "brandLogoDark"}
            types={brand ? BRAND_IMAGE_TYPES : IMAGE_TYPES}
            maxBytes={UPLOAD_MAX_BYTES}
            canEdit={canEdit}
            removeLabel="Use Built-in"
            upload={(form) => {
              form.set("slot", slot);
              return uploadBrandAsset(form);
            }}
            remove={() => removeBrandAsset(slot)}
          />
        );
      })}
    </div>
  );
}

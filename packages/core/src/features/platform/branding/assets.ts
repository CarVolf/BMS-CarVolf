import { z } from "zod";

/*
 * Brand assets set by a CarVolf Super Admin in Console → Branding. Each slot holds the public URL
 * of an uploaded image, or nothing to use the built-in artwork.
 *   - brandLogoLight / brandLogoDark: the CarVolf logo across the app (light pages, dark sidebar).
 *   - garageIcon / garageCover: what a garage shows until it uploads its own icon and cover.
 */

export const BRAND_ASSETS_KEY = "brand_assets";
export const BRAND_ASSETS_TAG = "platform:brand-assets";

export const BRAND_ASSET_SLOTS = ["brandLogoLight", "brandLogoDark", "garageIcon", "garageCover"] as const;
export type BrandAssetSlot = (typeof BRAND_ASSET_SLOTS)[number];

export const BRAND_ASSET_LABELS: Record<BrandAssetSlot, { title: string; hint: string }> = {
  brandLogoLight: { title: "Brand Logo", hint: "Dark lettering, for light pages such as sign-in." },
  brandLogoDark: { title: "Brand Logo on Dark", hint: "White lettering, for the sidebar." },
  garageIcon: { title: "Default Garage Icon", hint: "Shown and printed for garages that haven't added their own." },
  garageCover: { title: "Default Garage Cover", hint: "Cover image for garages that haven't added their own." },
};

/** Built-in cover (4:1) for a garage with no cover of its own when no default is uploaded. In both apps' public/brand. */
export const DEFAULT_GARAGE_COVER = "/brand/garage-cover.webp";

export type BrandAssets = Partial<Record<BrandAssetSlot, string>>;

const url = z.string().min(1).max(500);
const schema = z.object({ brandLogoLight: url, brandLogoDark: url, garageIcon: url, garageCover: url }).partial();

/** Stored JSON → assets; anything invalid is dropped so the built-in artwork shows. */
export function readBrandAssets(value: unknown): BrandAssets {
  const parsed = schema.safeParse(value && typeof value === "object" ? value : {});
  return parsed.success ? parsed.data : {};
}

export function isBrandAssetSlot(value: string): value is BrandAssetSlot {
  return (BRAND_ASSET_SLOTS as readonly string[]).includes(value);
}

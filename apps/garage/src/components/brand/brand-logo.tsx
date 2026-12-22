import { appSurface } from "@bms-carvolf/authorization/surface";
import { cn } from "@bms-carvolf/ui/utils";
import { getBrandAssets } from "@bms-carvolf/core/features/platform/branding/queries";
import { Logo, type LogoProduct } from "./logo";

/**
 * The CarVolf logo as the Super Admin set it in Console → Branding, falling back to the built-in
 * logo: CONSOLE on the console deployment, GARAGE elsewhere, unless `product` says which.
 * `variant` follows Logo: "light" is white lettering for dark backgrounds (sidebar).
 * Server component (reads the cached brand assets); client components keep using Logo.
 */
export async function BrandLogo({ variant = "dark", product = appSurface() === "console" ? "console" : "garage", className, eager }: { variant?: "dark" | "light"; product?: LogoProduct; className?: string; eager?: boolean }) {
  const assets = await getBrandAssets();
  const src = variant === "light" ? assets.brandLogoDark : assets.brandLogoLight;
  if (!src) return <Logo variant={variant} product={product} className={className} eager={eager} />;
  return (
    // eslint-disable-next-line @next/next/no-img-element -- uploaded brand logo from storage, any size
    <img src={src} alt="CarVolf Garage" loading={eager ? "eager" : "lazy"} className={cn("h-auto max-h-12 w-36 object-contain object-left", className)} />
  );
}

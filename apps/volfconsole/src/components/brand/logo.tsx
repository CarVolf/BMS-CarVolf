import Image from "next/image";
import { cn } from "@bms-carvolf/ui/utils";

// Official CarVolf logos (public/brand): the wolf over the wordmark, reading GARAGE or CONSOLE.
// Do not recolour or redraw. `dark` is dark lettering for light backgrounds; `light` is white
// lettering for the sidebar and dark backgrounds.
const LOGOS = {
  garage: { alt: "CarVolf Garage", width: 360, height: 200, dark: "/brand/carvolf-logo.svg", light: "/brand/carvolf-logo-white.svg" },
  console: { alt: "CarVolf Console", width: 1212, height: 570, dark: "/brand/carvolf-console-logo.svg", light: "/brand/carvolf-console-logo-white.svg" },
} as const;

/** Which logo: GARAGE for garage screens, documents and customers; CONSOLE for the Super Admin console. */
export type LogoProduct = keyof typeof LOGOS;

export function Logo({
  variant = "dark",
  product = "console",
  className,
  eager,
}: {
  variant?: "dark" | "light";
  product?: LogoProduct;
  className?: string;
  /** Above the fold (largest paint): load immediately instead of lazily. */
  eager?: boolean;
}) {
  const logo = LOGOS[product];
  return (
    <Image
      src={logo[variant]}
      alt={logo.alt}
      width={logo.width}
      height={logo.height}
      loading={eager ? "eager" : undefined}
      unoptimized
      className={cn("h-auto w-36", className)}
    />
  );
}

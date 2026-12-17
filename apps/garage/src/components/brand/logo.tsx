import Image from "next/image";
import { cn } from "@bms-carvolf/ui/utils";

// Official CarVolf Garage wordmark (public/brand). Do not recolour or redraw.
const SOURCES = {
  dark: "/brand/carvolf-logo.svg", // dark lettering, for light backgrounds
  light: "/brand/carvolf-logo-white.svg", // white lettering, for the sidebar and dark backgrounds
} as const;

export function Logo({
  variant = "dark",
  className,
  eager,
}: {
  variant?: keyof typeof SOURCES;
  className?: string;
  /** Above the fold (largest paint): load immediately instead of lazily. */
  eager?: boolean;
}) {
  return (
    <Image
      src={SOURCES[variant]}
      alt="CarVolf Garage"
      width={1436}
      height={318}
      loading={eager ? "eager" : undefined}
      unoptimized
      className={cn("h-auto w-36", className)}
    />
  );
}

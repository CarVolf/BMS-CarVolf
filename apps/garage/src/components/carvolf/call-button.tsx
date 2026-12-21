import { Phone } from "lucide-react";
import { Button } from "@bms-carvolf/ui/button";

/**
 * Rings a customer from the phone or tablet the page is open on. `phone` is the stored E.164
 * number (`+919829012345`) and goes into the `tel:` link as is; the page shows the formatted
 * number itself. Renders nothing without a number. Not a data change, so nothing is logged.
 */
export function CallButton({ phone, name, size = "default" }: { phone: string | null | undefined; name: string; size?: "default" | "lg" }) {
  const dial = phone?.replace(/[^\d+]/g, "");
  if (!dial) return null;
  return (
    <Button variant="outline" size={size} asChild>
      <a href={`tel:${dial}`} aria-label={`Call ${name}`}>
        <Phone aria-hidden />
        Call
      </a>
    </Button>
  );
}

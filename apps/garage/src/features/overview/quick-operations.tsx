import Link from "next/link";
import { Button } from "@bms-carvolf/ui/button";
import { Card, CardContent } from "@bms-carvolf/ui/card";

export type QuickOperation = { href: string; label: string };

/** Shortcut buttons under the stat cards. Takes `can(…) && {…}` entries; renders nothing when none are left. */
export function QuickOperations({ operations }: { operations: (QuickOperation | false)[] }) {
  const ops = operations.filter((o): o is QuickOperation => !!o);
  if (ops.length === 0) return null;
  return (
    <Card size="sm" className="mb-4">
      <CardContent className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <h2 id="quick-ops" className="text-sm font-medium text-foreground">
          Quick Operations
        </h2>
        <nav aria-labelledby="quick-ops" className="flex flex-wrap gap-2">
          {ops.map((o) => (
            <Button
              key={o.href + o.label}
              variant="outline"
              size="sm" asChild><Link href={o.href}>{o.label}</Link></Button>
          ))}
        </nav>
      </CardContent>
    </Card>
  );
}

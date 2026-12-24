import type { Metadata } from "next";
import { Wrench } from "lucide-react";
import { EmptyState } from "@/components/layout/empty-state";
import { StatusBadge } from "@/components/carvolf/status-badge";
import { Card, CardDescription, CardHeader, CardTitle } from "@bms-carvolf/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@bms-carvolf/ui/table";
import { getGarageServices } from "@bms-carvolf/core/features/platform/garages/queries";
import { formatDuration, formatINR } from "@bms-carvolf/utils/format";
import { switchState } from "@bms-carvolf/core/config/status";

export const metadata: Metadata = { title: "Garage Services" };

export default async function GarageServicesPage({ params }: PageProps<"/admin/garages/[id]/services">) {
  const { id } = await params;
  const rows = await getGarageServices(id);
  // Each service under its category (rows arrive sorted by category, then name); uncategorised last.
  const byCategory = new Map<string, typeof rows>();
  for (const r of rows) byCategory.set(r.category ?? "", [...(byCategory.get(r.category ?? "") ?? []), r]);
  const groups = [...byCategory].sort(([a], [b]) => (a === "" ? 1 : b === "" ? -1 : a.localeCompare(b))).map(([c, list]) => [c || "Other Services", list] as const);
  return (
    <Card className="gap-0 py-0">
      <CardHeader className="py-4">
        <CardTitle>Services</CardTitle>
        <CardDescription>The garage manages these in Settings → Services. A Super Admin turns Services on or off for it in Garage Features.</CardDescription>
      </CardHeader>
      {rows.length === 0 ? (
        <EmptyState icon={Wrench} title="No services" description="The garage hasn't added any services yet." />
      ) : (
        <Table label="Services">
          <TableHeader>
            <TableRow className="border-t">
              <TableHead>Service</TableHead>
              <TableHead className="text-right">Time</TableHead>
              <TableHead className="text-right">Price</TableHead>
              <TableHead>Status</TableHead>
            </TableRow>
          </TableHeader>
          {groups.map(([category, services]) => (
            <TableBody key={category}>
              <TableRow className="bg-background hover:bg-background">
                <th scope="colgroup" colSpan={4} className="px-4 py-2 text-left text-sm font-medium text-muted-foreground">
                  {category} <span className="font-normal tabular-nums">· {services.length}</span>
                </th>
              </TableRow>
              {services.map((s) => (
                <TableRow key={s.id}>
                  <TableCell>{s.name}</TableCell>
                  <TableCell className="text-right tabular-nums whitespace-nowrap">{formatDuration(s.minutes)}</TableCell>
                  <TableCell className="text-right tabular-nums whitespace-nowrap">{formatINR(s.price / 100)}</TableCell>
                  <TableCell><StatusBadge tone={switchState[s.isActive ? "on" : "off"].color}>{switchState[s.isActive ? "on" : "off"].label}</StatusBadge></TableCell>
                </TableRow>
              ))}
            </TableBody>
          ))}
        </Table>
      )}
    </Card>
  );
}

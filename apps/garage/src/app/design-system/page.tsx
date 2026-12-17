import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { Search, Plus, Wrench } from "lucide-react";
import { StatusBadge } from "@/components/carvolf/status-badge";
import { Button } from "@bms-carvolf/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@bms-carvolf/ui/card";
import { Input } from "@bms-carvolf/ui/input";
import { Label } from "@bms-carvolf/ui/label";
import { FieldsDemo } from "./fields-demo";
import { PageHeader } from "@/components/layout/page-header";
import { workOrderStatus, stockStatus, invoiceStatus } from "@bms-carvolf/core/config/status";
import { formatINR, formatKm } from "@bms-carvolf/utils/format";

export const metadata: Metadata = { title: "Design System" };

// Development reference for docs/design/design-system.md. Not served in production.
export default function DesignSystemPage() {
  if (process.env.NODE_ENV === "production") notFound();

  const swatches = [
    ["bg-card", "bg-base"],
    ["bg-background", "bg-subtle"],
    ["bg-muted", "bg-component"],
    ["bg-info-subtle", "bg-highlight"],
    ["bg-primary", "brand"],
    ["bg-primary", "bg-interactive"],
    ["bg-foreground", "fg-base"],
    ["bg-muted-foreground", "fg-subtle"],
    ["bg-muted-foreground", "fg-muted"],
    ["bg-muted-foreground", "fg-icon"],
    ["bg-border", "border-base"],
    ["bg-input", "border-strong"],
  ];
  const jobs = [
    { id: "CVG001_0142", customer: "Priya Mehta", vehicle: "Hyundai Creta SX", reg: "RJ14-CB-7781", km: 42310, amount: 11623, status: workOrderStatus.in_progress },
    { id: "CVG001_0141", customer: "Karan Singh", vehicle: "Tata Nexon EV", reg: "RJ-14-EV-2210", km: 18240, amount: 5192, status: workOrderStatus.awaiting_parts },
    { id: "CVG001_0139", customer: "Meera Rao", vehicle: "Maruti Baleno", reg: "RJ-14-AB-3310", km: 61002, amount: 0, status: workOrderStatus.rwr },
    { id: "CVG001_0138", customer: "Rohit Sharma", vehicle: "Maruti Swift ZXI", reg: "RJ-14-CA-1234", km: 42388, amount: 8950, status: workOrderStatus.awaiting_qc },
  ];

  return (
    <div className="mx-auto w-full max-w-5xl p-6 md:p-10">
      <PageHeader
        title="Design System"
        description="CarVolf UI on Ghost-UI foundations."
        actions={
          <>
            <Button variant="outline">Export</Button>
            <Button>
              <Plus />
              New Check-In
            </Button>
          </>
        }
      />

      <section className="mb-10">
        <h2 className="mb-3 text-lg font-semibold">Colour</h2>
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-4 lg:grid-cols-6">
          {swatches.map(([cls, name]) => (
            <div key={name} className="text-xs text-muted-foreground">
              <div className={`mb-1.5 h-12 rounded-md border border-border ${cls}`} />
              {name}
            </div>
          ))}
        </div>
      </section>

      <section className="mb-10">
        <h2 className="mb-3 text-lg font-semibold">Type</h2>
        <div className="space-y-2">
          <p className="text-2xl font-semibold">text-2xl · Job Cards</p>
          <p className="text-lg font-semibold">text-lg · Customer & Vehicle</p>
          <p className="text-base font-semibold">text-base semibold · Payment Summary</p>
          <p className="text-sm">text-sm · Body text in forms and panels.</p>
          <p className="text-sm text-muted-foreground">text-sm muted · Table cells, secondary text.</p>
          <p className="text-xs text-muted-foreground">text-xs · Meta, timestamps.</p>
          <p className="text-sm tabular-nums">tabular-nums · {formatINR(1234567.5)} · {formatKm(42310)}</p>
          <p className="font-mono text-sm">font-mono · CVG001_0142 · BP-SW-1102</p>
        </div>
      </section>

      <section className="mb-10">
        <h2 className="mb-3 text-lg font-semibold">Actions</h2>
        <div className="flex flex-wrap items-center gap-2">
          <Button>Create Estimate</Button>
          <Button variant="outline">Save as Draft</Button>
          <Button variant="secondary">Print</Button>
          <Button variant="ghost">Cancel</Button>
          <Button variant="destructive">Void Invoice</Button>
          <Button variant="link">View Invoice</Button>
          <Button size="sm" variant="outline">Small</Button>
          <Button size="lg">Large</Button>
          <Button size="icon" variant="outline" aria-label="Add service">
            <Wrench />
          </Button>
          <Button disabled>Disabled</Button>
        </div>
      </section>

      <section className="mb-10 grid gap-4 md:grid-cols-2">
        <div className="flex flex-col gap-2">
          <Label htmlFor="ds-reg">Registration Number</Label>
          <Input id="ds-reg" placeholder="RJ14-CB-7781" />
        </div>
        <div className="flex flex-col gap-2">
          <Label htmlFor="ds-search">Search</Label>
          <div className="relative">
            <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground" />
            <Input id="ds-search" className="pl-9" placeholder="Job, customer, vehicle…" />
          </div>
        </div>
        <div className="flex flex-col gap-2">
          <Label htmlFor="ds-err">Mobile</Label>
          <Input id="ds-err" aria-invalid defaultValue="98290" />
          <p className="text-xs text-destructive">Enter a 10-digit mobile number.</p>
        </div>
        <div className="flex flex-col gap-2">
          <Label htmlFor="ds-dis">Garage Code</Label>
          <Input id="ds-dis" disabled defaultValue="CVG001" />
        </div>
      </section>

      <section className="mb-10">
        <h2 className="mb-3 text-lg font-semibold">Select, Search and Date</h2>
        <FieldsDemo />
      </section>

      <section className="mb-10">
        <h2 className="mb-3 text-lg font-semibold">Status Tags</h2>
        <div className="flex flex-wrap gap-2">
          {[...Object.values(workOrderStatus), ...Object.values(invoiceStatus), ...Object.values(stockStatus)].map((s) => (
            <StatusBadge key={s.label} tone={s.color}>
              {s.label}
            </StatusBadge>
          ))}
        </div>
      </section>

      <section className="mb-10">
        <Card className="gap-0 py-0">
          <CardHeader className="border-b border-border py-4">
            <CardTitle>Job Cards</CardTitle>
            <CardDescription>4 active · 1 awaiting parts</CardDescription>
          </CardHeader>
          <CardContent className="overflow-x-auto px-0">
            <table className="w-full text-sm">
              <thead className="text-left text-muted-foreground">
                <tr className="border-b border-border">
                  <th className="px-4 py-2.5 text-sm font-medium">Job ID</th>
                  <th className="px-4 py-2.5 text-sm font-medium">Customer & Vehicle</th>
                  <th className="px-4 py-2.5 text-right text-sm font-medium">Odometer</th>
                  <th className="px-4 py-2.5 text-right text-sm font-medium">Amount</th>
                  <th className="px-4 py-2.5 text-sm font-medium">Status</th>
                </tr>
              </thead>
              <tbody>
                {jobs.map((j) => (
                  <tr key={j.id} className="border-b border-border last:border-0 hover:bg-accent">
                    <td className="px-4 py-2.5 font-mono">{j.id}</td>
                    <td className="px-4 py-2.5">
                      <div className="text-sm font-medium">{j.customer}</div>
                      <div className="text-xs text-muted-foreground">
                        {j.vehicle} · <span className="font-mono">{j.reg}</span>
                      </div>
                    </td>
                    <td className="px-4 py-2.5 text-right tabular-nums">{formatKm(j.km)}</td>
                    <td className="px-4 py-2.5 text-right tabular-nums">{j.amount ? formatINR(j.amount) : "—"}</td>
                    <td className="px-4 py-2.5">
                      <StatusBadge tone={j.status.color}>{j.status.label}</StatusBadge>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </CardContent>
        </Card>
      </section>
    </div>
  );
}

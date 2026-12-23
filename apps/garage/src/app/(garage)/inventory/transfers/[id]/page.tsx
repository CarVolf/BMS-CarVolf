import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { connection } from "next/server";
import { StatusBadge } from "@/components/carvolf/status-badge";
import { DetailList } from "@/components/layout/detail-list";
import { PageHeader } from "@/components/layout/page-header";
import { TransferActions } from "@/features/inventory/transfers/transfer-actions";
import { Card, CardContent, CardHeader, CardTitle } from "@bms-carvolf/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@bms-carvolf/ui/table";
import { can } from "@bms-carvolf/authorization/access";
import { transferTag } from "@bms-carvolf/core/config/status";
import { getTransfer } from "@bms-carvolf/core/features/inventory/transfers/queries";
import { formatQty, toMilli } from "@bms-carvolf/core/lib/quantity";
import { requireModule } from "@bms-carvolf/core/server/auth/session";
import { formatDate, formatRelativeDate } from "@bms-carvolf/utils/format";

export const metadata: Metadata = { title: "Transfer" };

const NUM = "text-right whitespace-nowrap tabular-nums";

export default async function TransferPage({ params }: PageProps<"/inventory/transfers/[id]">) {
  const ctx = await requireModule("inventory");
  const { id } = await params;
  await connection(); // the timeline shows relative times
  const data = await getTransfer(id);
  if (!data) notFound();
  const { transfer: t, from, to, lines } = data;
  const moved = t.status === "sent" || t.status === "completed";
  const any = (k: "returned" | "writtenOff") => lines.some((l) => toMilli(l[k]) > 0);
  const [back, lost] = [any("returned"), any("writtenOff")];
  const tag = transferTag({ status: t.status, settled: lines.some((l) => toMilli(l.left) < toMilli(l.quantity)) });
  const qty = (v: string) => (toMilli(v) > 0 ? formatQty(v) : "—");
  return (
    <>
      <PageHeader
        back="/inventory/transfers"
        title={t.number}
        description={`${from.name} to ${to.name}`}
        actions={<TransferActions id={t.id} number={t.number} status={t.status} from={from.name} to={to.name} lines={lines} canEdit={can(ctx.access, "inventory", "edit")} own={data.own} />}
      />
      <div className="grid items-start gap-4 lg:grid-cols-[minmax(0,1fr)_320px]">
        <Card className="min-w-0 gap-0 py-0">
          <CardHeader className="py-4">
            <CardTitle>Parts</CardTitle>
          </CardHeader>
          <Table label="Parts on this transfer">
            <TableHeader>
              <TableRow className="border-t">
                <TableHead>Part</TableHead>
                <TableHead className="text-right">{moved ? "Sent" : "Quantity"}</TableHead>
                {moved && <TableHead className="text-right">Received</TableHead>}
                {back && <TableHead className="text-right">Brought Back</TableHead>}
                {lost && <TableHead className="text-right">Written Off</TableHead>}
                {moved && <TableHead className="text-right">On the Way</TableHead>}
              </TableRow>
            </TableHeader>
            <TableBody>
              {lines.map((l) => (
                <TableRow key={l.id}>
                  <TableCell className="whitespace-normal">
                    <Link href={`/inventory/parts/${l.partId}`} className="text-sm font-medium hover:underline">
                      {l.name}
                    </Link>
                    <div className="font-mono text-xs text-muted-foreground">{l.partNumber}</div>
                  </TableCell>
                  <TableCell className={NUM}>{formatQty(l.quantity, l.unit)}</TableCell>
                  {moved && <TableCell className={NUM}>{qty(l.received)}</TableCell>}
                  {back && <TableCell className={NUM}>{qty(l.returned)}</TableCell>}
                  {lost && <TableCell className={NUM}>{qty(l.writtenOff)}</TableCell>}
                  {moved && <TableCell className={NUM}>{qty(l.left)}</TableCell>}
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </Card>
        <div className="flex flex-col gap-4">
          <Card>
            <CardHeader>
              <CardTitle>Details</CardTitle>
            </CardHeader>
            <CardContent>
              <DetailList
                columns={1}
                items={[
                  ["Status", <StatusBadge key="s" tone={tag.color}>{tag.label}</StatusBadge>],
                  ["From", from.name],
                  ["To", to.name],
                  ["Sent", t.sentAt ? `${formatDate(t.sentAt)}${data.sentBy ? ` by ${data.sentBy}` : ""}` : null],
                  ["Note", t.note],
                  ...(t.writeOffReason ? ([["Written Off", t.writeOffReason]] as [string, string][]) : []),
                ]}
              />
            </CardContent>
          </Card>
          <Card>
            <CardHeader>
              <CardTitle>Timeline</CardTitle>
            </CardHeader>
            <CardContent>
              <ol className="flex flex-col gap-3">
                {data.activity.map((a) => (
                  <li key={a.id} className="text-sm">
                    <p className="text-foreground">{a.summary}</p>
                    <p className="text-xs text-muted-foreground">
                      {a.actor} · {formatRelativeDate(a.at)}
                    </p>
                  </li>
                ))}
              </ol>
            </CardContent>
          </Card>
        </div>
      </div>
    </>
  );
}

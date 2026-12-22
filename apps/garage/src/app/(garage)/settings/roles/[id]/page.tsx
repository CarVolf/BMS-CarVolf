import type { Metadata } from "next";
import { PageTabs } from "@/components/layout/page-tabs";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Users } from "lucide-react";
import { EmptyState } from "@/components/layout/empty-state";
import { PageHeader } from "@/components/layout/page-header";
import { StatusBadge } from "@/components/carvolf/status-badge";
import { Card } from "@bms-carvolf/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@bms-carvolf/ui/table";
import { Tabs, TabsContent } from "@bms-carvolf/ui/tabs";
import { getRole } from "@bms-carvolf/core/features/staff/queries";
import { RoleMatrix } from "@/features/staff/role-matrix";
import { ADMIN_ROLE_KEY } from "@bms-carvolf/core/features/staff/rules";
import { LOGIN_STATE_LABELS } from "@bms-carvolf/core/features/staff/schemas";
import { requireModule } from "@bms-carvolf/core/server/auth/session";
import { recordStatus } from "@bms-carvolf/core/config/status";

export const metadata: Metadata = { title: "Role" };

export default async function RolePage({ params, searchParams }: PageProps<"/settings/roles/[id]">) {
  const ctx = await requireModule("staff", "settings");
  const { id } = await params;
  const sp = await searchParams;
  const TAB_VALUES = ["permissions", "staff"] as const;
  // Tabs are URL views (?tab=), so PageTabs can link them; the first is the default.
  const tab = TAB_VALUES.find((t) => t === sp.tab) ?? TAB_VALUES[0];
  const data = await getRole(id);
  if (!data) notFound();
  const { role, assigned } = data;

  return (
    <>
      <PageHeader
        back="/settings?tab=roles"
        title={role.name}
        description={[role.isSystem ? "System role" : "Custom role", `${assigned.length} assigned`, role.description].filter(Boolean).join(" · ")}
      />
      <PageTabs
        label="Role sections"
        tabs={[
          { href: `/settings/roles/${id}`, label: "Permissions" },
          { href: `/settings/roles/${id}?tab=staff`, label: `Assigned Staff (${assigned.length})` },
        ]}
      />
      <Tabs value={tab}>
        <TabsContent value="permissions" className="mt-4">
          <RoleMatrix
            key={role.updatedAt.toISOString()}
            role={{ id: role.id, key: role.key, name: role.name, description: role.description, isSystem: role.isSystem, permissions: role.permissions }}
            garageModules={ctx.garageModules}
            products={ctx.products}
            assignedCount={assigned.length}
            isAdminRole={role.key === ADMIN_ROLE_KEY}
            canDeleteDefault={ctx.staff?.roleKey === ADMIN_ROLE_KEY}
          />
        </TabsContent>
        <TabsContent value="staff" className="mt-4">
          <Card className="gap-0 py-0">
            {assigned.length === 0 ? (
              <EmptyState icon={Users} title="No staff have this role" description="Assign it from a staff member's Edit sheet." />
            ) : (
              <Table label="Staff with this role">
                <TableHeader>
                  <TableRow>
                    <TableHead>Name</TableHead>
                    <TableHead>Designation</TableHead>
                    <TableHead>Login</TableHead>
                    <TableHead>Status</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {assigned.map((s) => (
                    <TableRow key={s.id}>
                      <TableCell>
                        <Link href={`/staff/${s.id}`} className="text-sm font-medium hover:underline">{s.name}</Link>
                        <div className="font-mono text-xs text-muted-foreground">{s.employeeCode}</div>
                      </TableCell>
                      <TableCell className="text-muted-foreground">{s.designation ?? "—"}</TableCell>
                      <TableCell className="whitespace-nowrap">{LOGIN_STATE_LABELS[s.login]}</TableCell>
                      <TableCell>
                        <StatusBadge tone={recordStatus[s.status].color}>{recordStatus[s.status].label}</StatusBadge>
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            )}
          </Card>
        </TabsContent>
      </Tabs>
    </>
  );
}

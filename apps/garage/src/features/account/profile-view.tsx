import { PageHeader } from "@/components/layout/page-header";
import { DetailList } from "@/components/layout/detail-list";
import { StatusBadge } from "@/components/carvolf/status-badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@bms-carvolf/ui/card";
import { markerColor } from "@bms-carvolf/core/config/status";
import { PLATFORM_AREAS } from "@bms-carvolf/config/modules";
import { formatDate, formatDateTime } from "@bms-carvolf/utils/format";
import { formatMobile } from "@bms-carvolf/core/lib/validation";
import { actingStaffId } from "@bms-carvolf/core/lib/support";
import type { AppContext } from "@bms-carvolf/core/server/auth/session";
import { myProfile } from "@bms-carvolf/core/features/account/queries";
import { ChangePasswordForm, PersonalDetailsForm, ProfilePhoto, SignOutOthersButton } from "./profile-forms";
import { GENDERS } from "@bms-carvolf/core/features/account/schemas";
import { TwoFactorCard } from "./two-factor-card";

/**
 * My Profile, for anyone signed in: garage staff in the garage app, CarVolf admins in the
 * console. Personal details and password on the left; role, access and devices on the right.
 */
export async function ProfileView({ ctx, place }: { ctx: AppContext; place: "garage" | "console" }) {
  const p = await myProfile(ctx);
  const staffMember = Boolean(actingStaffId(ctx)) && place === "garage";
  const consoleRole = ctx.platform ? (ctx.platform.role === "super_admin" ? "CarVolf Super Admin" : "CarVolf Admin") : null;
  const role = place === "console" ? consoleRole : ctx.support ? "CarVolf Support" : (ctx.staff?.roleName ?? "Staff");
  const emailHelp = place === "console" || !staffMember ? "Your sign-in ID. Another Super Admin can change it from Admin Users." : "Your sign-in ID. Your Garage Admin or CarVolf can change it.";

  return (
    <>
      <PageHeader title="My Profile" description="Your photo, personal details, sign-in details and password." />
      <div className="grid items-start gap-4 lg:grid-cols-[minmax(0,1fr)_340px]">
        <div className="flex min-w-0 flex-col gap-4">
          <Card>
            <CardHeader>
              <div className="flex flex-wrap items-center justify-between gap-4">
                <div className="min-w-0">
                  <CardTitle className="truncate">{ctx.user.name}</CardTitle>
                  <CardDescription className="flex flex-wrap items-center gap-2">
                    <span className="truncate">{p.email}</span>
                    {role && <StatusBadge tone={markerColor}>{role}</StatusBadge>}
                  </CardDescription>
                </div>
              </div>
            </CardHeader>
            <CardContent className="flex flex-col gap-6">
              <ProfilePhoto name={ctx.user.name} image={p.image} />
              <PersonalDetailsForm
                defaults={{
                  name: ctx.user.name,
                  phone: p.phone ? formatMobile(p.phone) : "",
                  recoveryEmail: p.recoveryEmail ?? "",
                  dateOfBirth: p.dateOfBirth ?? "",
                  gender: (GENDERS as readonly string[]).includes(p.gender ?? "") ? (p.gender as (typeof GENDERS)[number]) : "",
                  department: p.department ?? "",
                  bio: p.bio ?? "",
                }}
                email={p.email}
                emailHelp={emailHelp}
                mobileRequired={staffMember}
                showDepartment={place === "garage"}
              />
            </CardContent>
          </Card>
          <Card>
            <CardHeader>
              <CardTitle>Change Password</CardTitle>
              <CardDescription>Use one you don&apos;t use anywhere else.</CardDescription>
            </CardHeader>
            <CardContent>
              <ChangePasswordForm />
            </CardContent>
          </Card>
        </div>

        <div className="flex flex-col gap-4">
          <Card>
            <CardHeader>
              <CardTitle>Access</CardTitle>
            </CardHeader>
            <CardContent>
              {place === "console" && ctx.platform ? (
                <DetailList
                  columns={1}
                  items={[
                    ["Role", consoleRole],
                    ["Console Areas", ctx.platform.role === "super_admin" ? "Every area" : PLATFORM_AREAS.filter((a) => ctx.platform!.areas.includes(a.key)).map((a) => a.label).join(", ")],
                    ["Garages", ctx.memberships.length ? ctx.memberships.map((m) => m.garageName).join(", ") : "None"],
                    ["Member Since", p.memberSince ? formatDate(p.memberSince) : null],
                  ]}
                />
              ) : (
                <DetailList
                  columns={1}
                  items={[
                    ["Garage", ctx.garage ? `${ctx.garage.name} (${ctx.garage.code})` : null],
                    ["Role", role],
                    ["Employee Code", p.staff ? <span key="c" className="font-mono">{p.staff.code}</span> : null],
                    ["Designation", p.staff?.designation ?? null],
                    ["Branches", ctx.branches.map((b) => b.name).join(", ") || null],
                    ["Joined", p.staff?.joiningDate ? formatDate(p.staff.joiningDate) : p.memberSince ? formatDate(p.memberSince) : null],
                  ]}
                />
              )}
            </CardContent>
          </Card>
          <Card>
            <CardHeader>
              <CardTitle>Sign-in &amp; Recovery</CardTitle>
              <CardDescription>How you sign in and how you get back in.</CardDescription>
            </CardHeader>
            <CardContent>
              <DetailList
                columns={1}
                items={[
                  ["Sign-in Email", p.email],
                  ["Mobile", p.phone ? formatMobile(p.phone) : "Not set"],
                  ["Recovery Email", p.recoveryEmail ?? "Not set"],
                  ["Password Reset", place === "console" ? "A one-time link from another Super Admin" : "A one-time link from your Garage Admin or CarVolf support"],
                ]}
              />
            </CardContent>
          </Card>
          {place === "garage" && !ctx.support && (
            <Card>
              <CardHeader>
                <CardTitle>Two-Step Sign-In</CardTitle>
              </CardHeader>
              <CardContent>
                {p.consoleAdmin ? (
                  <p className="text-sm text-muted-foreground">Set in the CarVolf Console, with your console account.</p>
                ) : (
                  <TwoFactorCard email={p.email} enabled={p.twoFactorEnabled} />
                )}
              </CardContent>
            </Card>
          )}
          <Card>
            <CardHeader>
              <CardTitle>Devices</CardTitle>
              <CardDescription>Where this login is signed in.</CardDescription>
            </CardHeader>
            <CardContent className="flex flex-col gap-4">
              <DetailList
                columns={1}
                items={[
                  ["This Device", p.signedInSince ? `Signed in ${formatDateTime(p.signedInSince)}` : "Signed in"],
                  ["Other Devices", p.otherDevices === 0 ? "None" : `${p.otherDevices} signed in`],
                ]}
              />
              <div>
                <SignOutOthersButton count={p.otherDevices} />
              </div>
            </CardContent>
          </Card>
        </div>
      </div>
    </>
  );
}

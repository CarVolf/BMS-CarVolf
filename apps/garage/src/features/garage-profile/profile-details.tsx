import Link from "next/link";
import { BadgeCheck, BarChart3, Building2, Crown, Globe, IndianRupee, Landmark, Mail, MapPin, Phone, Star, Store, User, Users, Wrench } from "lucide-react";
import { StatusBadge } from "@/components/carvolf/status-badge";
import { Card, CardAction, CardContent, CardHeader, CardTitle } from "@bms-carvolf/ui/card";
import { garageStatus } from "@bms-carvolf/core/config/status";
import { GARAGE_TYPE_LABELS } from "@bms-carvolf/core/features/platform/garages/schemas";
import type { garage } from "@bms-carvolf/database/schema";
import { formatDate, formatNumber } from "@bms-carvolf/utils/format";
import { NEW_TAB } from "@bms-carvolf/core/lib/new-tab";
import { cn } from "@bms-carvolf/ui/utils";
import { formatMobile } from "@bms-carvolf/core/lib/validation";
import { CopyButton } from "./copy-button";
import { PREFERENCES, SOCIAL_LINKS, type GarageProfileJson } from "@bms-carvolf/core/features/garage-profile/schemas";
import { SocialIcon } from "./social-icons";
import { StatRangeSelect } from "./stat-range-select";

type Garage = typeof garage.$inferSelect;

const href = (url: string) => (/^https?:\/\//i.test(url) ? url : `https://${url}`);
const bare = (url: string) => url.replace(/^https?:\/\//i, "").replace(/\/$/, "");

const compactINR = (paise: number) =>
  new Intl.NumberFormat("en-IN", { style: "currency", currency: "INR", notation: "compact", maximumFractionDigits: 1 }).format(paise / 100);

function initials(name: string) {
  return name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((p) => p[0]!.toUpperCase())
    .join("");
}

/** Label / value rows as the reference lays them out: label left, value right. */
function Rows({ items }: { items: [string, React.ReactNode][] }) {
  return (
    <dl className="flex flex-col gap-3 text-sm">
      {items.map(([label, value]) => (
        <div key={label} className="grid grid-cols-[minmax(0,2fr)_minmax(0,3fr)] gap-3">
          <dt className="text-muted-foreground">{label}</dt>
          <dd className="min-w-0 font-medium break-words text-foreground">{value || value === 0 ? value : "—"}</dd>
        </div>
      ))}
    </dl>
  );
}

function SectionTitle({ icon: Icon, children }: { icon: React.ComponentType<{ className?: string }>; children: React.ReactNode }) {
  return (
    <CardTitle className="flex items-center gap-2.5">
      <Icon className="size-5 text-primary" aria-hidden />
      {children}
    </CardTitle>
  );
}

/** Top of the profile: cover, icon, name, tagline, Garage ID, status, city, the customer rating and the plan. */
export function ProfileHero({
  garage: g,
  cover,
  icon,
  city,
  plan,
  canSeePlan,
  rating,
}: {
  garage: Garage;
  cover: string;
  icon: string;
  city: string | null;
  plan: { name: string; validTill: Date | string | null; trial: boolean } | null;
  canSeePlan: boolean;
  /** All-time garage rating from customers (1 to 5). */
  rating: { average: number | null; count: number };
}) {
  const status = garageStatus[g.status];
  const planBox = (
    <div className="flex items-center gap-3 rounded-card border border-border p-3 pr-5">
      <span className="flex size-11 shrink-0 items-center justify-center rounded-md bg-primary text-primary-foreground">
        <Crown className="size-5" aria-hidden />
      </span>
      <span className="flex flex-col">
        <span className="text-xs font-medium tracking-wide text-muted-foreground uppercase">Current Plan</span>
        <span className="text-sm font-semibold">{plan ? `${plan.name} Plan${plan.trial ? " (Trial)" : ""}` : "No live plan"}</span>
        {plan?.validTill && <span className="text-xs text-muted-foreground">Valid till {formatDate(plan.validTill)}</span>}
      </span>
    </div>
  );
  const stars = rating.average != null ? Math.round(rating.average) : 0;
  const ratingBox = (
    <div className="flex items-center gap-3 rounded-card border border-border p-3 pr-5">
      <span className="flex size-11 shrink-0 items-center justify-center rounded-md bg-warning-subtle text-warning-text">
        <Star className="size-5 fill-current" aria-hidden />
      </span>
      <span className="flex flex-col">
        <span className="text-xs font-medium tracking-wide text-muted-foreground uppercase">Customer Rating</span>
        {rating.count ? (
          <>
            <span className="flex items-center gap-1.5 text-sm font-semibold">
              <span className="tabular-nums">{rating.average!.toFixed(1)}</span>
              <span className="flex" role="img" aria-label={`${rating.average!.toFixed(1)} out of 5 stars`}>
                {[0, 1, 2, 3, 4].map((i) => (
                  <Star key={i} className={cn("size-3.5", i < stars ? "fill-warning text-warning" : "text-border")} aria-hidden />
                ))}
              </span>
            </span>
            <span className="text-xs text-muted-foreground">
              From {formatNumber(rating.count)} {rating.count === 1 ? "customer" : "customers"}
            </span>
          </>
        ) : (
          <>
            <span className="text-sm font-semibold">No ratings yet</span>
            <span className="text-xs text-muted-foreground">Share the link from Completed Jobs</span>
          </>
        )}
      </span>
    </div>
  );
  return (
    <Card className="gap-0 overflow-hidden py-0">
      {/* Shown whole at 4:1: the default artwork has lettering close to every edge. */}
      {/* eslint-disable-next-line @next/next/no-img-element -- garage cover from storage */}
      <img src={cover} alt="" className="aspect-4/1 w-full object-cover" />
      <div className="flex flex-col gap-4 p-4 sm:p-6 lg:flex-row lg:items-center lg:justify-between">
        <div className="flex flex-col gap-4 sm:flex-row sm:items-center">
          <div className="flex size-24 shrink-0 items-center justify-center overflow-hidden rounded-card border border-border bg-card p-3 sm:size-28">
            {/* eslint-disable-next-line @next/next/no-img-element -- garage icon from storage */}
            <img src={icon} alt={`${g.name} icon`} className="max-h-full max-w-full object-contain" />
          </div>
          <div className="flex min-w-0 flex-col gap-1.5">
            <h2 className="flex items-center gap-2 text-xl font-semibold">
              <span className="truncate">{g.name}</span>
              {g.status === "active" && <BadgeCheck className="size-5 shrink-0 text-primary" aria-label="Approved by CarVolf" />}
            </h2>
            {g.tagline && <p className="text-sm text-muted-foreground">{g.tagline}</p>}
            <p className="text-sm text-muted-foreground">
              Garage ID: <span className="font-mono font-medium text-foreground">{g.code}</span>
            </p>
            <div className="mt-1 flex flex-wrap items-center gap-2">
              <StatusBadge tone={status.color}>{status.label}</StatusBadge>
              {city && (
                <span className="inline-flex items-center gap-1.5 rounded-md bg-muted px-2 py-0.5 text-xs font-medium text-foreground">
                  <MapPin className="size-3.5" aria-hidden />
                  {city}
                </span>
              )}
            </div>
          </div>
        </div>
        {/* Customer rating above the current plan. */}
        <div className="flex flex-col gap-2 sm:flex-row lg:flex-col">
          {ratingBox}
          {canSeePlan ? (
            <Link href="/subscription" className="rounded-card hover:bg-accent">
              {planBox}
            </Link>
          ) : (
            planBox
          )}
        </div>
      </div>
    </Card>
  );
}

export type Payments = {
  upiId: string | null;
  branchName: string;
  branchId: string;
  bank: { holder?: string; bankName?: string; accountNumber?: string; ifsc?: string };
  methods: string[];
} | null;

/** Overview tab: business, contact and bank details; owner; garage stats. */
export function ProfileOverview({
  garage: g,
  profile: p,
  pendingName,
  pendingGstin,
  payments,
  canEditPayments,
  stats,
  range,
  ranges,
}: {
  garage: Garage;
  profile: GarageProfileJson;
  pendingName: string | null;
  pendingGstin: string | null;
  payments: Payments;
  canEditPayments: boolean;
  stats: { services: number; customers: number; revenuePaise: number; rating: { average: number | null; count: number } };
  range: string;
  ranges: { value: string; label: string }[];
}) {
  const socials = SOCIAL_LINKS.filter(({ key }) => p.social[key]);
  const tiles = [
    { icon: Wrench, value: formatNumber(stats.services), label: "Total Services", tone: "bg-info-subtle text-info-text" },
    { icon: Users, value: formatNumber(stats.customers), label: "Happy Customers", tone: "bg-success-subtle text-success-text" },
    { icon: IndianRupee, value: compactINR(stats.revenuePaise), label: "Total Revenue", tone: "bg-warning-subtle text-warning-text" },
    {
      icon: Star,
      value: stats.rating.average != null ? stats.rating.average.toFixed(1) : "—",
      label: stats.rating.count ? `Rating (${formatNumber(stats.rating.count)})` : "Rating",
      tone: "bg-pending-subtle text-pending-text",
      note: stats.rating.count ? `Average of ${stats.rating.count} customer ${stats.rating.count === 1 ? "rating" : "ratings"}, out of 5` : "No customer ratings yet. Share the rating link from Completed Jobs.",
    },
  ];
  return (
    <div className="flex flex-col gap-4">
      <div className="grid items-stretch gap-4 md:grid-cols-2 xl:grid-cols-3">
        <Card>
          <CardHeader>
            <SectionTitle icon={Store}>Business Information</SectionTitle>
          </CardHeader>
          <CardContent className="flex flex-col gap-4">
            <p className="text-sm whitespace-pre-line text-foreground">{g.description || <span className="text-muted-foreground">No description yet. Add one with Edit Profile.</span>}</p>
            <div className="border-t border-border pt-4">
              <Rows
                items={[
                  ["Business Name", g.legalName ?? g.name],
                  ["Business Type", GARAGE_TYPE_LABELS[g.type]],
                  ["Established", g.establishedYear],
                  ["GSTIN", g.gstin ? <span className="font-mono">{g.gstin}</span> : null],
                  ["PAN", g.pan ? <span className="font-mono">{g.pan}</span> : null],
                  ["Garage ID", <span key="c" className="font-mono">{g.code}</span>],
                ]}
              />
            </div>
            {pendingName && <p className="text-xs text-muted-foreground">Name change to “{pendingName}” is waiting for CarVolf.</p>}
            {pendingGstin && <p className="text-xs text-muted-foreground">GSTIN change to {pendingGstin} is waiting for CarVolf.</p>}
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <SectionTitle icon={Phone}>Contact Details</SectionTitle>
          </CardHeader>
          <CardContent className="flex flex-col gap-4">
            <ul className="flex flex-col gap-3 text-sm">
              <li className="flex items-center gap-3">
                <Phone className="size-4 shrink-0 text-primary" aria-hidden />
                {g.phone ? <a href={`tel:${g.phone}`} className="hover:underline">{formatMobile(g.phone)}</a> : <span className="text-muted-foreground">No phone</span>}
              </li>
              <li className="flex items-center gap-3">
                <Mail className="size-4 shrink-0 text-primary" aria-hidden />
                {g.email ? <a href={`mailto:${g.email}`} className="truncate hover:underline">{g.email}</a> : <span className="text-muted-foreground">No email</span>}
              </li>
              <li className="flex items-center gap-3">
                <Globe className="size-4 shrink-0 text-primary" aria-hidden />
                {g.website ? (
                  <a href={href(g.website)} {...NEW_TAB} className="truncate text-primary hover:underline">
                    {bare(g.website)}
                  </a>
                ) : (
                  <span className="text-muted-foreground">No website</span>
                )}
              </li>
            </ul>
            <div className="border-t border-border pt-4">
              <h3 className="mb-3 text-sm font-medium">Social Media</h3>
              {socials.length ? (
                <ul className="flex flex-wrap gap-3">
                  {socials.map(({ key, label }) => (
                    <li key={key}>
                      <a
                        href={href(p.social[key]!)}
                        {...NEW_TAB}
                        aria-label={`${label} (opens in a new tab)`}
                        title={label}
                        className="flex size-11 items-center justify-center rounded-lg border border-border bg-muted text-foreground transition-colors hover:border-primary hover:bg-primary hover:text-primary-foreground focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none"
                      >
                        <SocialIcon site={key} />
                      </a>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="text-sm text-muted-foreground">No links yet.</p>
              )}
            </div>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <SectionTitle icon={Landmark}>Bank Details</SectionTitle>
            {payments?.upiId && (
              <CardAction>
                <CopyButton value={payments.upiId} label="Copy UPI ID" />
              </CardAction>
            )}
          </CardHeader>
          <CardContent className="flex flex-col gap-4">
            {payments ? (
              <>
                <Rows
                  items={[
                    ["Account Holder", payments.bank.holder],
                    ["Bank Name", payments.bank.bankName],
                    ["Account Number", payments.bank.accountNumber ? <span className="font-mono">{payments.bank.accountNumber}</span> : null],
                    ["IFSC Code", payments.bank.ifsc ? <span className="font-mono">{payments.bank.ifsc}</span> : null],
                    ["UPI ID", payments.upiId ? <span className="font-mono">{payments.upiId}</span> : null],
                    ["Payment Methods", payments.methods.join(", ")],
                  ]}
                />
                <p className="text-xs text-muted-foreground">
                  From {payments.branchName}, the primary branch. Invoices show these details.{" "}
                  {canEditPayments && (
                    <Link href={`/branches/${payments.branchId}`} className="text-primary hover:underline">
                      Edit
                    </Link>
                  )}
                </p>
              </>
            ) : (
              <p className="text-sm text-muted-foreground">Add a primary branch to set bank and UPI details.</p>
            )}
          </CardContent>
        </Card>
      </div>

      <div className="grid items-stretch gap-4 xl:grid-cols-2">
        <Card>
          <CardHeader>
            <SectionTitle icon={User}>Owner Details</SectionTitle>
          </CardHeader>
          <CardContent className="flex flex-col gap-4">
            {p.owner.name ? (
              <>
                <div className="flex items-center gap-3">
                  <span aria-hidden className="flex size-12 shrink-0 items-center justify-center rounded-md bg-muted text-sm font-medium text-muted-foreground">
                    {initials(p.owner.name)}
                  </span>
                  <span className="flex flex-col">
                    <span className="text-sm font-semibold">{p.owner.name}</span>
                    {p.owner.designation && <span className="text-sm text-muted-foreground">{p.owner.designation}</span>}
                  </span>
                </div>
                <ul className="flex flex-col gap-3 text-sm">
                  {p.owner.phone && (
                    <li className="flex items-center gap-3">
                      <Phone className="size-4 shrink-0 text-primary" aria-hidden />
                      <a href={`tel:${p.owner.phone}`} className="hover:underline">{formatMobile(p.owner.phone)}</a>
                    </li>
                  )}
                  {p.owner.email && (
                    <li className="flex items-center gap-3">
                      <Mail className="size-4 shrink-0 text-primary" aria-hidden />
                      <a href={`mailto:${p.owner.email}`} className="truncate hover:underline">{p.owner.email}</a>
                    </li>
                  )}
                </ul>
              </>
            ) : (
              <p className="text-sm text-muted-foreground">No owner details yet. Add them with Edit Profile.</p>
            )}
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <SectionTitle icon={BarChart3}>Garage Stats</SectionTitle>
            <CardAction>
              <StatRangeSelect value={range} options={ranges} />
            </CardAction>
          </CardHeader>
          <CardContent>
            <ul className="grid grid-cols-2 gap-3 sm:grid-cols-4">
              {tiles.map((t) => (
                <li key={t.label} className={cn("flex flex-col items-center gap-1 rounded-card px-2 py-4 text-center", t.tone)} title={t.note}>
                  <t.icon className="size-5" aria-hidden />
                  <span className="text-xl font-semibold tabular-nums text-foreground">{t.value}</span>
                  <span className="text-xs text-muted-foreground">{t.label}</span>
                </li>
              ))}
            </ul>
          </CardContent>
        </Card>
      </div>
    </div>
  );
}

/** Preferences tab. Business hours are set per branch (Branches → a branch → Hours). */
export function ProfilePreferences({ profile: p }: { profile: GarageProfileJson }) {
  return (
    <Card className="max-w-[720px]">
      <CardHeader>
        <SectionTitle icon={Building2}>Preferences</SectionTitle>
      </CardHeader>
      <CardContent>
        <Rows items={PREFERENCES.map(({ key, label }) => [label, p.preferences[key] ? "On" : "Off"] as [string, React.ReactNode])} />
      </CardContent>
    </Card>
  );
}

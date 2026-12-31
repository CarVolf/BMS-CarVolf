import type { Metadata } from "next";
import { PageHeader } from "@/components/layout/page-header";
import { SettingsTabs } from "@/features/platform/settings/settings-tabs";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@bms-carvolf/ui/card";
import { BrandingForm } from "@/features/platform/branding/branding-form";
import { BrandAssetsPanel } from "@/features/platform/branding/brand-assets-panel";
import { DEFAULT_GARAGE_COVER } from "@bms-carvolf/core/features/platform/branding/assets";
import { brandingForConsole, brandingPreviewGarage, getBrandAssets } from "@bms-carvolf/core/features/platform/branding/queries";
import { formatDateTime } from "@bms-carvolf/utils/format";
import { requirePlatform } from "@bms-carvolf/core/server/auth/session";

export const metadata: Metadata = { title: "Platform Branding" };

export default async function BrandingPage() {
  const ctx = await requirePlatform("branding");
  const [{ settings, updatedAt, updatedBy }, assets, previewGarage] = await Promise.all([brandingForConsole(), getBrandAssets(), brandingPreviewGarage()]);
  const superAdmin = ctx.platform.role === "super_admin";
  return (
    <>
      <PageHeader
        title="Platform Branding"
        description={updatedAt ? `Last changed ${formatDateTime(updatedAt)}${updatedBy ? ` by ${updatedBy}` : ""}.` : "CarVolf's logo and the defaults every garage starts with."}
      />
      <SettingsTabs />
      <div className="flex flex-col gap-4">
        <Card>
          <CardHeader>
            <CardTitle>Brand Assets</CardTitle>
            <CardDescription>
              {superAdmin ? "The CarVolf logo, and the icon and cover every garage starts with. Garages can replace their own icon and cover." : "Only a Super Admin can change these."}
            </CardDescription>
          </CardHeader>
          <CardContent>
            <BrandAssetsPanel assets={assets} canEdit={superAdmin} />
          </CardContent>
        </Card>
        <BrandingForm
          defaults={settings}
          canEdit
          preview={{
            garage: previewGarage,
            defaultIcon: assets.garageIcon ?? null,
            defaultCover: assets.garageCover ?? DEFAULT_GARAGE_COVER,
            logoSrc: assets.brandLogoLight ?? null,
          }}
        />
      </div>
    </>
  );
}

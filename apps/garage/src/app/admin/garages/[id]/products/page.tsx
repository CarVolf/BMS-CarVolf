import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { ProductLinesPanel } from "@/features/platform/products/product-lines-panel";
import { garageProductLines } from "@bms-carvolf/core/features/platform/products/queries";
import { PRODUCT_LINES_REMOVABLE } from "@bms-carvolf/config/products";
import { requirePlatform } from "@bms-carvolf/core/server/auth/session";

export const metadata: Metadata = { title: "Garage Product Lines" };

export default async function GarageProductsPage({ params }: PageProps<"/admin/garages/[id]/products">) {
  const ctx = await requirePlatform("garages");
  const { id } = await params;
  const data = await garageProductLines(id);
  if (!data) notFound();
  return <ProductLinesPanel {...data} superAdmin={ctx.platform.role === "super_admin"} removable={PRODUCT_LINES_REMOVABLE} />;
}

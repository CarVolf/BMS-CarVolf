import { requirePlatform } from "@bms-carvolf/core/server/auth/session";
import { readProducts } from "@bms-carvolf/core/server/auth/products";
import { db } from "@bms-carvolf/core/server/db";
import { ProductPanel } from "@/features/products/product-panel";

export default async function ProductsPage({ params }: { params: Promise<{ id: string }> }) {
  const ctx = await requirePlatform("features");
  const { id } = await params;
  const { products } = await readProducts(db, id);
  return <ProductPanel garageId={id} products={products} editable={ctx.platform.role === "super_admin"} />;
}

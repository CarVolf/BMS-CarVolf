import type { Metadata } from "next";
import { AddVehicle } from "@/screens/add-vehicle";

export const metadata: Metadata = { title: "Add Vehicle" };

/** ?garage=<id> returns to booking at that garage after saving. */
export default async function Page({ searchParams }: { searchParams: Promise<{ garage?: string | string[] }> }) {
  const { garage } = await searchParams;
  return <AddVehicle garageId={typeof garage === "string" ? garage : undefined} />;
}

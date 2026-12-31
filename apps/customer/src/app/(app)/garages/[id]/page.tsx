import type { Metadata } from "next";
import { GarageDetails } from "@/screens/garages";

export const metadata: Metadata = { title: "Garage" };

export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  return <GarageDetails id={(await params).id} />;
}

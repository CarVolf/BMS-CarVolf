import type { Metadata } from "next";
import { FindGarage } from "@/screens/garages";

export const metadata: Metadata = { title: "Find a Garage" };

export default function Page() {
  return <FindGarage />;
}

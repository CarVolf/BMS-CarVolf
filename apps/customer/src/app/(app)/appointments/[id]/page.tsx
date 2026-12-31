import type { Metadata } from "next";
import { AppointmentDetails } from "@/screens/appointments";

export const metadata: Metadata = { title: "Appointment" };

export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  return <AppointmentDetails id={(await params).id} />;
}

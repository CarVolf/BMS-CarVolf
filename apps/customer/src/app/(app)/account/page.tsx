import type { Metadata } from "next";
import { Account } from "@/screens/account";

export const metadata: Metadata = { title: "Account" };

export default function Page() {
  return <Account />;
}

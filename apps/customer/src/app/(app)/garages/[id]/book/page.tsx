import type { Metadata } from "next";
import { BookService } from "@/screens/book";

export const metadata: Metadata = { title: "Book Service" };

/** ?branch=<id>: the branch chosen on the garage's page. */
export default async function Page({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ branch?: string | string[] }> }) {
  const [{ id }, { branch }] = await Promise.all([params, searchParams]);
  return <BookService id={id} branchId={typeof branch === "string" ? branch : undefined} />;
}

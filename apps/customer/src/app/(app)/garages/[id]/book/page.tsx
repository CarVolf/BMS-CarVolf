import type { Metadata } from "next";
import { BookService } from "@/screens/book";

export const metadata: Metadata = { title: "Book Service" };

export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  return <BookService id={(await params).id} />;
}

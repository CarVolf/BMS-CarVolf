import Link from "next/link";

export default function NotFound() {
  return (
    <main className="grid min-h-dvh place-items-center p-6 text-center">
      <div>
        <h1 className="text-[24px] leading-8">This page doesn&apos;t exist</h1>
        <p className="mt-1 text-soft">The link may be old or mistyped.</p>
        <Link href="/" className="btn mt-6">Go to Home</Link>
      </div>
    </main>
  );
}

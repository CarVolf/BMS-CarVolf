"use client";

export default function ErrorPage({ reset }: { error: Error; reset: () => void }) {
  return (
    <main className="grid min-h-dvh place-items-center p-6 text-center">
      <div role="alert">
        <h1 className="text-[24px] leading-8">This page couldn&apos;t open</h1>
        <p className="mt-1 text-soft">Your bookings are not affected. Try opening it again.</p>
        <button type="button" className="btn mt-6" onClick={reset}>Try Again</button>
      </div>
    </main>
  );
}

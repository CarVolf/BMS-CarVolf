import { Suspense } from "react";
import type { Metadata } from "next";
import Link from "next/link";
import { BrandLogo } from "@/components/brand/brand-logo";
import { buttonVariants } from "@bms-carvolf/ui/button";
import { ResetPasswordForm } from "@/features/account/reset-password-form";

// The link carries a one-time token: never indexed, never sent on as a referrer.
export const metadata: Metadata = { title: "Reset Password", robots: { index: false, follow: false }, referrer: "no-referrer" };

export default function ResetPasswordPage({ searchParams }: PageProps<"/reset-password">) {
  return (
    <div className="flex flex-1 flex-col items-center justify-center gap-8 bg-background p-6">
      <BrandLogo variant="dark" className="w-40" />
      <div className="w-full max-w-md rounded-xl border border-border bg-card p-6">
        <Suspense fallback={<div className="h-72" />}>
          <Body searchParams={searchParams} />
        </Suspense>
      </div>
    </div>
  );
}

async function Body({ searchParams }: { searchParams: PageProps<"/reset-password">["searchParams"] }) {
  const { token, uid } = await searchParams;
  if (typeof token !== "string" || typeof uid !== "string" || !token || !uid) {
    return (
      <>
        <h1 className="text-2xl font-semibold text-foreground">Link Incomplete</h1>
        <p className="mt-1 mb-6 text-sm text-muted-foreground">Open the full link from the reset email, or ask for a new one.</p>
        <Link href="/forgot-password" className={buttonVariants({ variant: "outline" })}>
          Ask for a New Link
        </Link>
      </>
    );
  }
  return (
    <>
      <h1 className="text-2xl font-semibold text-foreground">Choose a New Password</h1>
      <p className="mt-1 mb-6 text-sm text-muted-foreground">Saving it signs you out everywhere else. The link works once.</p>
      <ResetPasswordForm uid={uid} token={token} />
    </>
  );
}

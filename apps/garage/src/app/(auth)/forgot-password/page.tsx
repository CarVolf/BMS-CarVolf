import { Suspense } from "react";
import type { Metadata } from "next";
import Link from "next/link";
import { connection } from "next/server";
import { appSurface } from "@bms-carvolf/authorization/surface";
import { buttonVariants } from "@bms-carvolf/ui/button";
import { resetHelpText, selfServiceResetAvailable } from "@bms-carvolf/core/features/account/password-reset";
import { ForgotPasswordForm } from "@/features/account/forgot-password-form";

export const metadata: Metadata = { title: "Forgot Password", robots: { index: false, follow: false } };

export default function ForgotPasswordPage() {
  return (
    <>
      <h1 className="text-2xl font-semibold text-foreground">Forgot Password</h1>
      <Suspense fallback={<div className="h-48" />}>
        <Body />
      </Suspense>
    </>
  );
}

async function Body() {
  // Read at request time, so switching email on in the deploy's environment takes effect without a rebuild.
  await connection();
  if (!selfServiceResetAvailable()) {
    return (
      <>
        <p className="mt-1 mb-8 text-sm text-muted-foreground">Password reset by email isn&apos;t available yet. {resetHelpText(appSurface())}</p>
        <Link href="/login" className={buttonVariants({ variant: "outline", size: "lg" })}>
          Back to Sign In
        </Link>
      </>
    );
  }
  return (
    <>
      <p className="mt-1 mb-8 text-sm text-muted-foreground">Enter the email you sign in with. We&apos;ll send a link to choose a new password.</p>
      <ForgotPasswordForm />
    </>
  );
}

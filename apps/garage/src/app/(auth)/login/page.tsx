import { appSurface } from "@bms-carvolf/authorization/surface";
import { Suspense } from "react";
import type { Metadata } from "next";
import { connection } from "next/server";
import { resetHelpText, selfServiceResetAvailable } from "@bms-carvolf/core/features/account/password-reset";
import { AuthForm } from "@/components/auth/auth-form";

export const metadata: Metadata = { title: "Sign In" };

/**
 * Development-only test login prefill. NODE_ENV is inlined at build time, so production
 * builds never read or render these values.
 */
function devLoginDefaults() {
  if (process.env.NODE_ENV !== "development" || process.env.DEV_LOGIN_AUTOFILL !== "true") return undefined;
  const email = process.env.SEED_OWNER_EMAIL;
  const password = process.env.SEED_OWNER_PASSWORD;
  return email && password ? { email, password } : undefined;
}

export default function LoginPage() {
  const defaults = devLoginDefaults();
  // The console and the garage app are separate deployments with separate sign-ins (src/lib/surface.ts).
  const surface = appSurface();
  const intro =
    surface === "console"
      ? "For CarVolf staff. Sign in with your CarVolf admin account."
      : surface === "garage"
        ? "Use the email your garage registered for you."
        : "Use the email your garage or CarVolf registered for you.";
  return (
    <>
      <h1 className="text-2xl font-semibold text-foreground">{surface === "console" ? "CarVolf Console" : "Sign In"}</h1>
      <p className="mt-1 mb-8 text-sm text-muted-foreground">{defaults ? "Test owner account filled in (development only)." : intro}</p>
      <Suspense>
        <LoginForm defaults={defaults} />
      </Suspense>
    </>
  );
}

/**
 * The form, with the Forgot Password link or who to ask. Read at request time, so switching email
 * on in the deploy's environment takes effect without a rebuild.
 */
async function LoginForm({ defaults }: { defaults?: { email: string; password: string } }) {
  await connection();
  const forgotPassword = selfServiceResetAvailable() ? ({ available: true } as const) : ({ available: false, help: resetHelpText(appSurface()) } as const);
  return <AuthForm defaults={defaults} forgotPassword={forgotPassword} />;
}

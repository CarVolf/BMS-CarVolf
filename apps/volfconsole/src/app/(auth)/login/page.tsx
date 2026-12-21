import { appSurface } from "@bms-carvolf/authorization/surface";
import { Suspense } from "react";
import type { Metadata } from "next";
import { connection } from "next/server";
import { AuthForm } from "@/components/auth/auth-form";

export const metadata: Metadata = { title: "Sign In" };

/**
 * Development-only test login prefill. NODE_ENV is inlined at build time, so production
 * builds never read or render these values. The console fills the seeded Super Admin
 * (superadmin@ on the SEED_OWNER_EMAIL domain, see apps/garage/scripts/seed.ts), because the
 * garage owner cannot sign in to the console.
 */
function devLoginDefaults(surface: ReturnType<typeof appSurface>) {
  if (process.env.NODE_ENV !== "development" || process.env.DEV_LOGIN_AUTOFILL !== "true") return undefined;
  const ownerEmail = process.env.SEED_OWNER_EMAIL;
  const password = process.env.SEED_OWNER_PASSWORD;
  if (!ownerEmail || !password) return undefined;
  const domain = ownerEmail.split("@")[1];
  if (surface === "console") return domain ? { email: `superadmin@${domain}`, password, label: "Test Super Admin" } : undefined;
  return { email: ownerEmail, password, label: "Test owner" };
}

export default function LoginPage() {
  // The console and the garage app are separate deployments with separate sign-ins (src/lib/surface.ts).
  const surface = appSurface();
  const dev = devLoginDefaults(surface);
  const defaults = dev ? { email: dev.email, password: dev.password } : undefined;
  const intro =
    surface === "console"
      ? "For CarVolf staff. Sign in with your CarVolf admin account."
      : surface === "garage"
        ? "Use the email your garage registered for you."
        : "Use the email your garage or CarVolf registered for you.";
  return (
    <>
      <h1 className="text-2xl font-semibold text-foreground">{surface === "console" ? "CarVolf Console" : "Sign In"}</h1>
      <p className="mt-1 mb-8 text-sm text-muted-foreground">{dev ? `${dev.label} account filled in (development only).` : intro}</p>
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
  // This app has no email sender: resets go through a CarVolf Super Admin.
  const forgotPassword = { available: false, help: "Ask a CarVolf Super Admin to reset access." } as const;
  return <AuthForm defaults={defaults} forgotPassword={forgotPassword} />;
}

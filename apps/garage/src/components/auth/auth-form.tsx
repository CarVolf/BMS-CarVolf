"use client";

import { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Button } from "@bms-carvolf/ui/button";
import { Input } from "@bms-carvolf/ui/input";
import { Checkbox } from "@bms-carvolf/ui/checkbox";
import { Label } from "@bms-carvolf/ui/label";
import { InputOTP, InputOTPGroup, InputOTPSlot } from "@bms-carvolf/ui/input-otp";
import { authClient, signIn } from "@bms-carvolf/core/lib/auth-client";

/** The server's "Too many … Try again in 3 minutes." when it gave one, otherwise `fallback`. */
function tooManyMessage(message: string | undefined, fallback: string): string {
  return message?.startsWith("Too many") && /Try again in \d/.test(message) ? message : fallback;
}

/**
 * What the login form offers a person who forgot their password: the Forgot Password page once
 * email works (selfServiceResetAvailable), otherwise who to ask.
 */
export type ForgotPassword = { available: true } | { available: false; help: string };

export function AuthForm({
  defaults,
  forgotPassword,
}: {
  /** Development-only prefill; never passed in production (see login page). */
  defaults?: { email: string; password: string };
  forgotPassword: ForgotPassword;
}) {
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  // Two-step sign-in (console): after the password, a code from the authenticator or a backup code.
  const [step, setStep] = useState<"password" | "code">("password");
  const [useBackup, setUseBackup] = useState(false);
  const [code, setCode] = useState("");
  // "Trust this device": skip the code on this browser for 30 days (TRUSTED_DEVICE_DAYS, auth.ts).
  const [trustDevice, setTrustDevice] = useState(false);

  function finish() {
    // Every sign-in starts on the person's home: Overview (the console's Overview on the console),
    // or their first screen when their role has no Overview. Never the page they were on before.
    router.replace("/");
    router.refresh();
  }

  async function onSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const formEl = event.currentTarget;
    setError(null);
    setPending(true);
    const form = new FormData(formEl);
    const email = String(form.get("email"));
    const password = String(form.get("password"));

    const { data, error } = await signIn.email({ email, password });

    setPending(false);
    if (error) {
      // 429: the per-IP or per-account sign-in limit (src/server/auth/auth.ts). Its message says how long to wait.
      setError(error.status === 429 ? tooManyMessage(error.message, "Too many sign-in attempts. Try again in a minute.") : (error.message ?? "Couldn't sign in. Check the email and password."));
      return;
    }
    // Clear typed credentials: Next keeps visited pages alive in the background, and on a
    // shared counter PC the next person must not find the previous user's details here.
    formEl.reset();
    if (data && "twoFactorRedirect" in data && data.twoFactorRedirect) {
      setStep("code");
      return;
    }
    finish();
  }

  async function onCode(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);
    setPending(true);
    const value = code.trim();
    const { error } = useBackup ? await authClient.twoFactor.verifyBackupCode({ code: value, trustDevice }) : await authClient.twoFactor.verifyTotp({ code: value, trustDevice });
    setPending(false);
    setCode("");
    if (error) {
      if (error.status === 401 && /expired|invalid two factor cookie|not found/i.test(error.message ?? "")) {
        setStep("password");
        setError("That sign-in took too long. Enter your password again.");
        return;
      }
      if (error.code === "TOO_MANY_ATTEMPTS_REQUEST_NEW_CODE") {
        // Five wrong codes end this sign-in; the password starts a new one.
        setStep("password");
        setError("Too many wrong codes for this sign-in. Enter your password again.");
        return;
      }
      // 429: the account's code check is locked, or this network sent too many codes. The message says how long.
      const locked = error.status === 429 || /lock/i.test(error.message ?? "");
      setError(locked ? tooManyMessage(error.message, "Too many wrong codes. Try again in 15 minutes.") : useBackup ? "That backup code didn't work. Each one works once." : "That code didn't match. Codes change every 30 seconds; enter the one showing now.");
      return;
    }
    finish();
  }

  if (step === "code") {
    return (
      <form method="post" onSubmit={onCode} className="flex flex-col gap-4">
        <p className="text-sm text-muted-foreground">
          {useBackup ? "Enter one of the backup codes you saved when you set up two-step sign-in." : "Enter the 6-digit code from your authenticator app."}
        </p>
        <div className="flex flex-col gap-2">
          <Label htmlFor="code">{useBackup ? "Backup Code" : "Code"}</Label>
          {useBackup ? (
            <Input id="code" name="code" required autoComplete="off" autoCapitalize="none" className="font-mono" value={code} onChange={(e) => setCode(e.target.value)} />
          ) : (
            <InputOTP id="code" maxLength={6} inputMode="numeric" pattern="^[0-9]*$" autoComplete="one-time-code" autoFocus value={code} onChange={setCode}>
              <InputOTPGroup>
                {Array.from({ length: 6 }, (_, i) => (
                  <InputOTPSlot key={i} index={i} />
                ))}
              </InputOTPGroup>
            </InputOTP>
          )}
        </div>
        <label className="flex items-start gap-2 text-sm text-foreground">
          <Checkbox className="mt-0.5" checked={trustDevice} onCheckedChange={(v) => setTrustDevice(Boolean(v))} />
          <span>
            <span className="font-medium">Trust this device for 30 days</span>
            <span className="block text-muted-foreground">No code on this browser until then. Leave it off on a shared computer.</span>
          </span>
        </label>
        {error && (
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
        )}
        <Button type="submit" size="lg" disabled={pending || (!useBackup && code.length !== 6) || (useBackup && !code.trim())}>
          {pending ? "Checking…" : "Verify"}
        </Button>
        <Button
          type="button"
          variant="ghost"
          onClick={() => {
            setUseBackup(!useBackup);
            setCode("");
            setError(null);
          }}
        >
          {useBackup ? "Use Authenticator Code" : "Use a Backup Code"}
        </Button>
      </form>
    );
  }

  return (
    <form method="post" onSubmit={onSubmit} className="flex flex-col gap-4">
      <div className="flex flex-col gap-2">
        <Label htmlFor="email">Email</Label>
        <Input
          id="email"
          name="email"
          type="email"
          required
          autoComplete="username"
          defaultValue={defaults?.email}
        />
      </div>
      <div className="flex flex-col gap-2">
        <Label htmlFor="password">Password</Label>
        <Input
          id="password"
          name="password"
          type="password"
          required
          minLength={8}
          autoComplete="current-password"
          defaultValue={defaults?.password}
        />
      </div>
      {error && (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}
      <Button type="submit" size="lg" disabled={pending}>
        {pending ? "Signing In…" : "Sign In"}
      </Button>
      {forgotPassword.available ? (
        <Link href="/forgot-password" className="self-center text-sm text-primary underline-offset-4 hover:underline">
          Forgot Password?
        </Link>
      ) : (
        <p className="text-center text-sm text-muted-foreground">Forgot password? {forgotPassword.help}</p>
      )}
    </form>
  );
}

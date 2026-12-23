"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@bms-carvolf/ui/button";
import { Input } from "@bms-carvolf/ui/input";
import { InputOTP, InputOTPGroup, InputOTPSlot } from "@bms-carvolf/ui/input-otp";
import { FormField } from "@/components/forms/form-field";
import { confirmMfaSetup, startMfaSetup, type MfaSetup } from "@bms-carvolf/core/features/account/two-factor-actions";

/** Six digits from an authenticator app, as one field. */
export function CodeInput({ id, value, onChange, disabled }: { id?: string; value: string; onChange: (v: string) => void; disabled?: boolean }) {
  return (
    <InputOTP id={id} maxLength={6} inputMode="numeric" pattern="^[0-9]*$" autoComplete="one-time-code" value={value} onChange={onChange} disabled={disabled}>
      <InputOTPGroup>
        {Array.from({ length: 6 }, (_, i) => (
          <InputOTPSlot key={i} index={i} />
        ))}
      </InputOTPGroup>
    </InputOTP>
  );
}

/**
 * Three steps: password, scan and confirm, save backup codes. The backup codes come with the
 * secret in step 1 but are shown only once the first code has confirmed the authenticator.
 */
export function TwoFactorSetup({ email, place = "console", onDone }: { email: string; place?: "console" | "garage"; onDone?: () => void }) {
  const product = place === "console" ? "CarVolf Console" : "CarVolf Garage";
  // Its own page in the console; a section inside My Profile in the garage app.
  const Heading = place === "console" ? "h1" : "h3";
  const headingClass = place === "console" ? "text-2xl font-semibold text-foreground" : "text-base font-semibold text-foreground";
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [setup, setSetup] = useState<MfaSetup | null>(null);
  const [done, setDone] = useState(false);
  const [password, setPassword] = useState("");
  const [code, setCode] = useState("");
  const [error, setError] = useState<{ field?: string; message: string } | null>(null);
  const [copied, setCopied] = useState(false);

  function fail(r: { message: string; fieldErrors?: Record<string, string[]> }) {
    const [field, messages] = Object.entries(r.fieldErrors ?? {})[0] ?? [];
    setError(field ? { field, message: messages![0]! } : { message: r.message });
  }

  function submitPassword(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setError(null);
    startTransition(async () => {
      const r = await startMfaSetup(password);
      setPassword("");
      if (!r.ok) return fail(r);
      setSetup(r.data);
    });
  }

  function submitCode(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setError(null);
    startTransition(async () => {
      const r = await confirmMfaSetup(code);
      setCode("");
      if (!r.ok) return fail(r);
      setDone(true);
    });
  }

  if (done && setup) {
    const text = setup.backupCodes.join("\n");
    return (
      <div className="flex flex-col gap-4">
        <Heading className={headingClass}>Save Your Backup Codes</Heading>
        <p className="text-sm text-muted-foreground">
          Two-step sign-in is on. If you lose your phone, each of these codes signs you in once instead of an authenticator code. Keep them somewhere safe; this is the only time they are shown.
        </p>
        <ol className="grid grid-cols-2 gap-2 rounded-card border border-border bg-muted p-4 font-mono text-sm">
          {setup.backupCodes.map((c) => (
            <li key={c}>{c}</li>
          ))}
        </ol>
        <div className="flex gap-2">
          <Button
            variant="outline"
            className="flex-1"
            onClick={async () => {
              await navigator.clipboard.writeText(text);
              setCopied(true);
            }}
          >
            {copied ? "Copied" : "Copy Codes"}
          </Button>
          <Button variant="outline" className="flex-1" asChild>
            <a href={`data:text/plain;charset=utf-8,${encodeURIComponent(`${product} backup codes for ${email}\n\n${text}\n`)}`} download={`carvolf-${place}-backup-codes.txt`}>
              Download
            </a>
          </Button>
        </div>
        <Button
          size="lg"
          onClick={() => {
            if (place === "console") router.replace("/admin");
            router.refresh();
            onDone?.();
          }}
        >
          {place === "console" ? "Continue to Console" : "Done"}
        </Button>
      </div>
    );
  }

  if (setup) {
    return (
      <form method="post" onSubmit={submitCode} className="flex flex-col gap-4" noValidate>
        <Heading className={headingClass}>Scan the QR Code</Heading>
        <p className="text-sm text-muted-foreground">Open an authenticator app (Google Authenticator, Microsoft Authenticator, 1Password) and scan this code, then enter the 6-digit code it shows.</p>
        {/* SVG made on the server by the qrcode library from the otpauth URI; no user input in it. */}
        <div className="mx-auto w-48 rounded-card border border-border bg-white p-2" dangerouslySetInnerHTML={{ __html: setup.qrSvg }} />
        <p className="text-center text-sm text-muted-foreground">
          Can&apos;t scan? Enter this key instead:
          {/* Wraps between its groups of four: globals.css keeps other mono spans on one line. */}
          <span className="mt-1 block font-mono text-balance whitespace-normal text-foreground select-all">{setup.manualKey}</span>
        </p>
        <FormField label="Code" required error={error?.field === "code" ? error.message : undefined}>
          {(p) => (
            <div className="flex justify-center">
              <CodeInput id={p.id} value={code} onChange={setCode} disabled={pending} />
            </div>
          )}
        </FormField>
        {error && !error.field && (
          <p role="alert" className="text-sm text-destructive">
            {error.message}
          </p>
        )}
        <Button type="submit" size="lg" disabled={pending || code.length !== 6}>
          {pending ? "Checking…" : "Turn On Two-Step Sign-In"}
        </Button>
      </form>
    );
  }

  return (
    <form method="post" onSubmit={submitPassword} className="flex flex-col gap-4" noValidate>
      <Heading className={headingClass}>Set Up Two-Step Sign-In</Heading>
      <p className="text-sm text-muted-foreground">
        {place === "console" ? (
          <>
            CarVolf Console accounts sign in with a password and a code from an authenticator app on your phone. Set it up for <span className="text-foreground">{email}</span> to continue.
          </>
        ) : (
          <>
            After your password, <span className="text-foreground">{email}</span> will also need a code from an authenticator app on your phone. Someone who learns your password still can&apos;t sign in.
          </>
        )}
      </p>
      <FormField label="Password" required error={error?.field === "password" ? error.message : undefined} help="Your current password, to confirm it's you.">
        {(p) => <Input {...p} type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} />}
      </FormField>
      {error && !error.field && (
        <p role="alert" className="text-sm text-destructive">
          {error.message}
        </p>
      )}
      <Button type="submit" size="lg" disabled={pending || !password}>
        {pending ? "Checking…" : "Continue"}
      </Button>
    </form>
  );
}

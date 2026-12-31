"use client";

import { OTPField } from "@base-ui/react/otp-field";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { Logo, SampleNote, SessionProblem } from "@/components/shell";
import { MobileField, NameField } from "@/components/detail-fields";
import { GoogleButton, googleOffered } from "@/components/google-button";
import { ErrorText, Plate, TextField } from "@/components/ui";
import { api, useAction, useSession } from "@/data/api";
import { RETURNING } from "@/data/sample-data";
import type { Customer } from "@/data/types";
import { CONSENT } from "@/lib/consent";
import { CODE_LENGTH, displayMobile, EMAIL_MAX, emailError, mobileError, nameError, normaliseEmail, normaliseMobile, RESEND_SECONDS } from "@/lib/validation";

export function SignIn() {
  const session = useSession();
  const router = useRouter();
  const [sentTo, setSentTo] = useState<string | null>(null);
  const [registered, setRegistered] = useState(false);
  const signedIn = session?.state === "signed_in";
  useEffect(() => {
    if (signedIn) router.replace(registered ? "/vehicles/new" : "/");
  }, [signedIn, registered, router]);

  if (session?.state === "unavailable") return <SessionProblem message={session.message} />;
  return (
    <div className="grid min-h-dvh grid-rows-[auto_1fr] lg:grid-cols-2 lg:grid-rows-1">
      <section aria-label="CarVolf" className="bg-brand px-6 pb-9 pt-7 lg:flex lg:flex-col lg:p-14">
        <Logo height={30} />
        <div className="mt-9 lg:my-auto">
          <p className="max-w-[11ch] text-[38px] font-bold leading-[42px] tracking-[-0.02em] lg:text-[64px] lg:leading-[66px]">Book your car&apos;s next service</p>
          <div className="mt-7 text-[32px] lg:mt-10"><Plate registration="RJ14CB7781" size={32} /></div>
        </div>
      </section>
      <main className="flex justify-center px-5 py-8 lg:items-center">
        <div className="w-full max-w-[400px]">
          {!session || signedIn ? null
            : session.state === "needs_details" ? <Details customer={session.customer} onSaved={() => setRegistered(true)} />
            : sentTo ? <Code email={sentTo} onChange={() => setSentTo(null)} />
            : <Email onSent={setSentTo} />}
        </div>
      </main>
    </div>
  );
}

function Email({ onSent }: { onSent: (email: string) => void }) {
  const [value, setValue] = useState("");
  const { busy, error, setError, run } = useAction();
  const google = useAction();
  const working = busy || google.busy;
  return (
    <>
      <form
        method="post"
        noValidate
        onSubmit={async (e) => {
          e.preventDefault();
          const wrong = emailError(value);
          if (wrong) return setError(wrong);
          const email = normaliseEmail(value);
          if (await run(() => api.requestCode(email))) onSent(email);
        }}
      >
        <h1 className="mb-6 text-[24px] leading-[30px]">Sign in or register</h1>
        <TextField label="Email" name="email" type="email" inputMode="email" autoComplete="email" autoCapitalize="none" spellCheck={false} placeholder="name@example.com" maxLength={EMAIL_MAX} value={value} error={error} onChange={(e) => { setValue(e.target.value); setError(null); }} />
        <button className="btn mt-4 w-full" disabled={working}>{busy ? "Sending Code" : "Send Code"}</button>
        <p className="mt-3 px-5 text-[13px] leading-5 text-soft">We&apos;ll email you a 6-digit code.</p>
      </form>
      {googleOffered && (
        <div className="mt-5">
          <p className="mb-5 flex items-center gap-3 text-soft before:h-px before:flex-1 before:bg-line after:h-px after:flex-1 after:bg-line">or</p>
          <GoogleButton busy={working} onToken={(t) => void google.run(() => api.signInWithGoogle(t))} />
          <ErrorText>{google.error}</ErrorText>
        </div>
      )}
      <div className="mt-6"><SampleNote>Sample data: no email is sent, and any 6-digit code works. Use {RETURNING.email} for a customer with a car and bookings, or any other email to register. Google isn&apos;t asked: its button signs in a sample customer.</SampleNote></div>
    </>
  );
}

function Code({ email, onChange }: { email: string; onChange: () => void }) {
  const [code, setCode] = useState("");
  const [left, setLeft] = useState(RESEND_SECONDS);
  const { busy, error, setError, run } = useAction();
  useEffect(() => {
    if (left <= 0) return;
    const t = setTimeout(() => setLeft(left - 1), 1000);
    return () => clearTimeout(t);
  }, [left]);
  return (
    <form
      method="post"
      onSubmit={(e) => {
        e.preventDefault();
        void run(() => api.verifyCode(email, code));
      }}
    >
      <h1 className="text-[24px] leading-[30px]"><label htmlFor="code">Enter the 6-digit code</label></h1>
      <p className="mt-1 text-soft">
        Sent to <span className="break-words text-ink">{email}</span>. If it isn&apos;t in your inbox, check spam.{" "}
        <button type="button" className="font-semibold text-ink underline underline-offset-4" onClick={onChange}>Change Email</button>
      </p>
      <OTPField.Root id="code" length={CODE_LENGTH} value={code} onValueChange={(v) => { setCode(v); setError(null); }} className="my-6 flex gap-2">
        {Array.from({ length: CODE_LENGTH }, (_, i) => (
          <OTPField.Input key={i} autoFocus={i === 0} aria-label={i === 0 ? undefined : `Digit ${i + 1} of ${CODE_LENGTH}`}
            className="num h-[58px] w-0 min-w-0 flex-1 rounded-[24px] border border-line-strong text-center text-[24px] font-semibold outline-none focus:border-ink focus:ring-4 focus:ring-brand" />
        ))}
      </OTPField.Root>
      <ErrorText>{error}</ErrorText>
      <button className="btn mt-2 w-full" disabled={busy || code.length < CODE_LENGTH}>{busy ? "Verifying" : "Verify"}</button>
      <div className="mt-4 text-center text-soft">
        {left > 0 ? <p className="num">Send a new code in 0:{String(left).padStart(2, "0")}</p>
          : <button type="button" className="font-semibold text-ink underline underline-offset-4" disabled={busy} onClick={async () => { if (await run(() => api.requestCode(email))) { setCode(""); setLeft(RESEND_SECONDS); } }}>Send New Code</button>}
      </div>
    </form>
  );
}

function Details({ customer, onSaved }: { customer: Customer; onSaved: () => void }) {
  const [name, setName] = useState(customer.name);
  const [mobile, setMobile] = useState(displayMobile(customer.mobile));
  const [agreed, setAgreed] = useState(false);
  const [wrong, setWrong] = useState<{ name?: string | null; mobile?: string | null; consent?: string | null }>({});
  const { busy, error, run } = useAction();
  return (
    <form
      method="post"
      noValidate
      onSubmit={(e) => {
        e.preventDefault();
        const w = { name: nameError(name), mobile: mobileError(mobile), consent: agreed ? null : "Tick the box to continue." };
        setWrong(w);
        if (w.name || w.mobile || w.consent) return;
        onSaved(); // Before the session changes, so the redirect goes on to Add Vehicle.
        void run(() => api.saveDetails({ name, mobile: normaliseMobile(mobile), consentVersion: CONSENT.version }));
      }}
    >
      <h1 className="text-[24px] leading-[30px]">Your Details</h1>
      <p className="mb-6 mt-1 text-soft">Garages see your name and call this number when you book.</p>
      <div className="space-y-4">
        <NameField autoFocus={!customer.name} value={name} error={wrong.name} onChange={(v) => { setName(v); setWrong({ ...wrong, name: null }); }} />
        <MobileField autoFocus={Boolean(customer.name)} value={mobile} error={wrong.mobile} onChange={(v) => { setMobile(v); setWrong({ ...wrong, mobile: null }); }} />
      </div>
      <label className="mt-5 flex items-start gap-3 px-5 text-[14px] leading-5">
        <input type="checkbox" name="consent" checked={agreed} aria-invalid={wrong.consent ? true : undefined} aria-describedby={wrong.consent ? "consent-error" : undefined} onChange={(e) => { setAgreed(e.target.checked); setWrong({ ...wrong, consent: null }); }} className="mt-px size-5 shrink-0 accent-ink" />
        {CONSENT.text}
      </label>
      <ErrorText id="consent-error">{wrong.consent}</ErrorText>
      <ErrorText>{error}</ErrorText>
      <button className="btn mt-4 w-full" disabled={busy}>{busy ? "Saving" : "Save and Continue"}</button>
      <p className="mt-4 text-center text-[14px] text-soft">
        Signed in as <span className="break-words">{customer.email}</span>.{" "}
        <button type="button" className="font-semibold text-ink underline underline-offset-4" onClick={() => void run(() => api.signOut())}>Use Another Email</button>
      </p>
    </form>
  );
}

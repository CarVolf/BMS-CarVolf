"use client";

import { OTPField } from "@base-ui/react/otp-field";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { Logo, SampleNote, SessionProblem } from "@/components/shell";
import { ErrorText, Plate, TextField } from "@/components/ui";
import { api, useAction, useSession } from "@/data/api";
import { CONSENT } from "@/lib/consent";
import { CODE_LENGTH, displayMobile, mobileError, NAME_MAX, nameError, normaliseMobile, RESEND_SECONDS } from "@/lib/validation";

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
            : session.state === "needs_details" ? <Details onSaved={() => setRegistered(true)} />
            : sentTo ? <Code mobile={sentTo} onChange={() => setSentTo(null)} />
            : <Mobile onSent={setSentTo} />}
        </div>
      </main>
    </div>
  );
}

function Mobile({ onSent }: { onSent: (mobile: string) => void }) {
  const [value, setValue] = useState("");
  const { busy, error, setError, run } = useAction();
  return (
    <form
      method="post"
      noValidate
      onSubmit={async (e) => {
        e.preventDefault();
        const wrong = mobileError(value);
        if (wrong) return setError(wrong);
        const mobile = normaliseMobile(value);
        if (await run(() => api.requestCode(mobile))) onSent(mobile);
      }}
    >
      <h1 className="mb-6 text-[24px] leading-[30px]">Sign in or register</h1>
      <TextField label="Mobile Number" name="mobile" type="tel" inputMode="tel" autoComplete="tel-national" placeholder="98290 12345" maxLength={20} value={value} error={error} className="num text-[18px] font-medium"
        onChange={(e) => { setValue(e.target.value); setError(null); }}
        lead={<span className="border-r border-line-strong pr-3 text-soft">+91</span>} />
      <button className="btn mt-4 w-full" disabled={busy}>{busy ? "Sending Code" : "Send Code"}</button>
      <p className="mt-3 px-5 text-[13px] leading-5 text-soft">We&apos;ll text you a 6-digit code.</p>
      <div className="mt-6"><SampleNote>Sample data: no SMS is sent, and any 6-digit code works. Use 98290 12345 for a customer with a car and bookings, or any other number to register.</SampleNote></div>
    </form>
  );
}

function Code({ mobile, onChange }: { mobile: string; onChange: () => void }) {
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
        void run(() => api.verifyCode(mobile, code));
      }}
    >
      <h1 className="text-[24px] leading-[30px]"><label htmlFor="code">Enter the 6-digit code</label></h1>
      <p className="mt-1 text-soft">
        Sent to <span className="num">+91 {displayMobile(mobile)}</span>.{" "}
        <button type="button" className="font-semibold text-ink underline underline-offset-4" onClick={onChange}>Change</button>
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
          : <button type="button" className="font-semibold text-ink underline underline-offset-4" disabled={busy} onClick={async () => { if (await run(() => api.requestCode(mobile))) { setCode(""); setLeft(RESEND_SECONDS); } }}>Send New Code</button>}
      </div>
    </form>
  );
}

function Details({ onSaved }: { onSaved: () => void }) {
  const [name, setName] = useState("");
  const [agreed, setAgreed] = useState(false);
  const [mustAgree, setMustAgree] = useState(false);
  const [wrong, setWrong] = useState<string | null>(null);
  const { busy, error, setError, run } = useAction();
  return (
    <form
      method="post"
      noValidate
      onSubmit={(e) => {
        e.preventDefault();
        const wrongName = nameError(name);
        setWrong(wrongName);
        setMustAgree(!agreed);
        if (wrongName || !agreed) return;
        onSaved(); // Before the session changes, so the redirect goes on to Add Vehicle.
        void run(() => api.saveName(name, CONSENT.version));
      }}
    >
      <h1 className="text-[24px] leading-[30px]">Your Details</h1>
      <p className="mb-6 mt-1 text-soft">Garages see this name with your bookings.</p>
      <TextField label="Full Name" name="name" autoComplete="name" autoFocus maxLength={NAME_MAX} value={name} error={wrong} onChange={(e) => { setName(e.target.value); setWrong(null); setError(null); }} />
      <label className="mt-5 flex items-start gap-3 px-5 text-[14px] leading-5">
        <input type="checkbox" name="consent" checked={agreed} aria-invalid={mustAgree || undefined} aria-describedby={mustAgree ? "consent-error" : undefined} onChange={(e) => { setAgreed(e.target.checked); setMustAgree(false); }} className="mt-px size-5 shrink-0 accent-ink" />
        {CONSENT.text}
      </label>
      <ErrorText id="consent-error">{mustAgree ? "Tick the box to continue." : null}</ErrorText>
      <ErrorText>{error}</ErrorText>
      <button className="btn mt-4 w-full" disabled={busy}>{busy ? "Saving" : "Save and Continue"}</button>
    </form>
  );
}

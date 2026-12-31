"use client";

import Image from "next/image";
import { useEffect, useEffectEvent, useRef, useState } from "react";
import { sampleApi } from "@/data/api";

type Google = {
  accounts: {
    id: {
      initialize(o: { client_id: string; callback: (r: { credential?: string }) => void }): void;
      renderButton(el: HTMLElement, o: Record<string, string | number>): void;
    };
  };
};
declare global {
  interface Window {
    google?: Google;
  }
}

const CLIENT_ID = process.env.NEXT_PUBLIC_GOOGLE_CLIENT_ID;
/** Whether to offer Google at all: always on sample data, else once a client ID is set. */
export const googleOffered = Boolean(sampleApi || CLIENT_ID);

let script: Promise<void> | null = null;
/** Google's own script, loaded only where the button is shown. */
function loadGoogle(): Promise<void> {
  script ??= new Promise<void>((resolve, reject) => {
    const el = document.createElement("script");
    el.src = "https://accounts.google.com/gsi/client";
    el.async = true;
    el.onload = () => resolve();
    el.onerror = () => {
      el.remove();
      script = null; // So opening the page again tries again.
      reject(new Error("Google's sign-in script didn't load."));
    };
    document.head.append(el);
  });
  return script;
}

/** Hands back Google's ID token. CarVolf-API checks it; nothing here trusts it. */
export function GoogleButton({ busy, onToken }: { busy: boolean; onToken: (idToken: string) => void }) {
  if (sampleApi) {
    return (
      <button type="button" className="btn btn-outline min-h-[50px]! w-full border-line-strong!" disabled={busy} onClick={() => onToken("sample")}>
        <Image src="/brand/google-g.svg" alt="" width={20} height={20} unoptimized />Continue with Google
      </button>
    );
  }
  return <RealButton onToken={onToken} />;
}

function RealButton({ onToken }: { onToken: (idToken: string) => void }) {
  const place = useRef<HTMLDivElement>(null);
  const [failed, setFailed] = useState(false);
  const signedIn = useEffectEvent((r: { credential?: string }) => {
    if (r.credential) onToken(r.credential);
  });
  useEffect(() => {
    let live = true;
    loadGoogle().then(
      () => {
        const id = window.google?.accounts.id;
        if (!live || !place.current || !id) return;
        id.initialize({ client_id: CLIENT_ID!, callback: (r) => signedIn(r) });
        id.renderButton(place.current, { type: "standard", theme: "outline", size: "large", shape: "pill", text: "continue_with", logo_alignment: "center", width: Math.min(400, place.current.clientWidth) });
      },
      () => live && setFailed(true),
    );
    return () => {
      live = false;
    };
  }, []);
  if (failed) return <p className="text-center text-soft">Google sign-in didn&apos;t load. Use your email instead.</p>;
  return <div ref={place} className="min-h-11" />;
}

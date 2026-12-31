"use client";

import Image from "next/image";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { CalendarDays, House, Store, UserRound } from "lucide-react";
import { useEffect, type ReactNode } from "react";
import { api, sampleApi, useSession } from "@/data/api";

const TABS = [
  { href: "/", label: "Home", icon: House },
  { href: "/garages", label: "Garages", icon: Store },
  { href: "/appointments", label: "Appointments", icon: CalendarDays },
  { href: "/account", label: "Account", icon: UserRound },
];

export const Logo = ({ height = 26 }: { height?: number }) => (
  <Image src="/brand/carvolf-logo-black.svg" alt="CarVolf" width={(height * 960) / 203.2} height={height} unoptimized priority />
);

export const SampleNote = ({ children }: { children: ReactNode }) =>
  sampleApi && <p className="rounded-card bg-canvas px-4 py-3 text-[13px] leading-5 text-soft">{children}</p>;

/** When the site can't tell who is signed in. */
export const SessionProblem = ({ message }: { message: string }) => (
  <main className="grid min-h-dvh place-items-center p-6 text-center">
    <div role="alert">
      <p>{message}</p>
      <button type="button" className="btn mt-5" onClick={() => void api.reloadSession()}>Try Again</button>
    </div>
  </main>
);

/** Sidebar on a computer, tab bar on a phone. Sends anyone not signed in to Sign In; the real API must refuse them too. */
export function Shell({ children }: { children: ReactNode }) {
  const session = useSession();
  const router = useRouter();
  const path = usePathname();
  const out = session?.state === "signed_out" || session?.state === "needs_details";
  useEffect(() => {
    if (out) router.replace("/sign-in");
  }, [out, router]);

  if (session?.state === "unavailable") return <SessionProblem message={session.message} />;
  if (session?.state !== "signed_in") return <div role="status" aria-label="Loading" className="min-h-dvh" />;
  const active = (href: string) => (href === "/" ? path === "/" : path.startsWith(href)) || (href === "/account" && path.startsWith("/vehicles"));

  return (
    <div className="min-h-dvh lg:pl-64">
      <a href="#content" className="sr-only z-50 rounded-full bg-ink px-4 py-2 text-surface focus:not-sr-only focus:fixed focus:left-3 focus:top-3">Skip to Content</a>
      <aside className="fixed inset-y-0 left-0 hidden w-64 flex-col border-r border-line p-5 lg:flex">
        <Link href="/" className="px-3 pb-8 pt-2"><Logo /></Link>
        <nav aria-label="Main" className="space-y-1.5">
          {TABS.map(({ href, label, icon: Icon }) => (
            <Link key={href} href={href} aria-current={active(href) ? "page" : undefined} className="flex h-12 items-center gap-3 rounded-full px-4 font-medium hover:bg-muted aria-[current=page]:bg-brand aria-[current=page]:font-semibold">
              <Icon aria-hidden size={21} />{label}
            </Link>
          ))}
        </nav>
        <div className="mt-auto"><SampleNote>Sample data. The garages and bookings are invented, and nothing is sent.</SampleNote></div>
      </aside>
      <main id="content" className="mx-auto max-w-5xl pb-28 lg:pb-12">{children}</main>
      <nav aria-label="Main" className="fixed inset-x-0 bottom-0 z-30 flex border-t border-line bg-surface px-2 pb-[max(10px,env(safe-area-inset-bottom))] pt-2 lg:hidden">
        {TABS.map(({ href, label, icon: Icon }) => (
          <Link key={href} href={href} aria-current={active(href) ? "page" : undefined} className="group flex-1 text-center text-[12px] font-medium leading-4 text-soft aria-[current=page]:font-semibold aria-[current=page]:text-ink">
            <span className="mx-auto mb-1 grid h-8 w-14 place-items-center rounded-full group-aria-[current=page]:bg-brand"><Icon aria-hidden size={22} /></span>
            {label}
          </Link>
        ))}
      </nav>
    </div>
  );
}

/** Page padding, and a readable width for forms. */
export const Page = ({ narrow, children }: { narrow?: boolean; children: ReactNode }) => (
  <div className={`px-5 pt-5 lg:px-10 lg:pt-9 ${narrow ? "max-w-[640px]" : ""}`}>{children}</div>
);

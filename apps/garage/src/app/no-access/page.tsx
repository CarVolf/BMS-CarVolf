import { Suspense } from "react";
import type { Metadata } from "next";
import Link from "next/link";
import { ShieldAlert } from "lucide-react";
import { BrandLogo } from "@/components/brand/brand-logo";
import { EmptyState } from "@/components/layout/empty-state";
import { buttonVariants } from "@bms-carvolf/ui/button";
import { isModuleKey, moduleDef } from "@bms-carvolf/config/modules";
import { moduleReleased } from "@bms-carvolf/config/products";
import { SignOutLink } from "@/features/account/change-password-form";

export const metadata: Metadata = { title: "No Access" };

const REASONS: Record<string, { title: string; description: string }> = {
  garage: { title: "This garage isn't active", description: "It may be awaiting CarVolf approval, or it has been deactivated. Contact your garage owner or CarVolf support." },
  setup: { title: "Your account isn't set up yet", description: "Ask your Garage Admin to assign you a role and a branch." },
  none: { title: "You're not part of a garage", description: "Ask your Garage Admin to invite you, or sign in with a different account." },
  // Separate apps (src/lib/surface.ts): console admins sign in only at the console, garage staff only at the garage app.
  "garage-account": { title: "This is the CarVolf console", description: "It's for CarVolf staff only. Sign in at your garage's CarVolf Garage page instead." },
};

export default function NoAccess({ searchParams }: PageProps<"/no-access">) {
  return (
    <main className="flex flex-1 flex-col items-center justify-center gap-8 bg-background p-6">
      <BrandLogo variant="dark" className="w-40" eager />
      <div className="w-full max-w-md rounded-xl border border-border bg-card">
        <Suspense fallback={<div className="h-56" />}>
          <Message searchParams={searchParams} />
        </Suspense>
      </div>
    </main>
  );
}

async function Message({ searchParams }: { searchParams: PageProps<"/no-access">["searchParams"] }) {
  const { reason, module } = await searchParams;
  const key = typeof module === "string" && isModuleKey(module) ? module : null;
  const copy = key
    ? { title: `You don't have access to ${moduleReleased(key) ? moduleDef(key).label : "this page"}`, description: "It isn't in your role, your garage's plan or this branch. Ask your Garage Admin if you need it." }
    : (REASONS[typeof reason === "string" ? reason : "none"] ?? REASONS.none!);

  return (
    <EmptyState
      icon={ShieldAlert}
      titleAs="h1"
      title={copy.title}
      description={copy.description}
      action={
        <div className="flex gap-2">
          {key && (
            <Link href="/" className={buttonVariants({ variant: "outline" })}>
              Go to My Home
            </Link>
          )}
          <SignOutLink variant={key ? "ghost" : "default"}>Use Another Account</SignOutLink>
        </div>
      }
    />
  );
}

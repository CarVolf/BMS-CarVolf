import Link from "next/link";
import { Store } from "lucide-react";
import { BrandLogo } from "@/components/brand/brand-logo";
import type { LogoProduct } from "@/components/brand/logo";
import { MobileNav } from "./mobile-nav";
import { PageTransition } from "./page-transition";
import { ProfileMenu } from "./profile-menu";
import { ShowAt } from "./show-at";
import { SidebarNav } from "./sidebar-nav";

export type NavGroup = {
  label: string;
  /** `match`: the paths an item covers, for an item that stands for several pages. */
  items: { key: string; label: string; href: string; icon: React.ReactNode; match?: string[] }[];
};

type Props = {
  /**
   * The garage name or "Platform Console": beside the profile in the top bar from 1024px up,
   * under the logo in the sidebar (and the phone menu) below that, so it shows once.
   */
  context: string;
  /** Which CarVolf logo the sidebar carries; the console passes "console". */
  product?: LogoProduct;
  /** Replaces the plain `context` label in the top bar, e.g. the garage name with a branch menu. */
  contextMenu?: React.ReactNode;
  groups: NavGroup[];
  /** `profileHref` adds My Profile to the profile menu. */
  user: { name: string; subtitle: string; profileHref?: string };
  /** Under the garage name in the sidebar below 1024px, e.g. the branch switcher. */
  switcher?: React.ReactNode;
  /** Beside the logo (sidebar) and in the phone top bar, e.g. the notifications bell. */
  notifications?: React.ReactNode;
  /**
   * The header search trigger, drawn for the phone's dark bar ("sidebar") or the top bar beside
   * the profile ("surface"); only one is mounted at a time, so its shortcut and dialog exist once.
   */
  search?: (tone: "surface" | "sidebar") => React.ReactNode;
  /** A strip above the content surface, e.g. the CarVolf support-mode notice with Exit. */
  banner?: React.ReactNode;
  children: React.ReactNode;
};

function SidebarContent({ context, product, groups, switcher, notifications }: Pick<Props, "context" | "product" | "groups" | "switcher" | "notifications">) {
  return (
    <div className="flex h-full flex-col">
      <div className="flex flex-col gap-3 px-6 pt-6 pb-4">
        <div className="flex items-center justify-between gap-2">
          <Link href="/" aria-label="CarVolf Garage home">
            <BrandLogo variant="light" eager product={product} className="w-32" />
          </Link>
          {notifications && (
            <ShowAt media="(min-width: 768px)">
              <div className="-mr-2">{notifications}</div>
            </ShowAt>
          )}
        </div>
        <p className="truncate text-xs text-sidebar-label lg:hidden">{context}</p>
        {switcher && <div className="lg:hidden">{switcher}</div>}
      </div>
      <SidebarNav groups={groups} />
    </div>
  );
}

/**
 * CarVolf chrome: matte-black sidebar with the white wordmark, content surface with a top bar.
 * The top bar is each page's PageHeader (title and description, so they render with the page);
 * the profile menu is pinned to its right edge here, at every width.
 */
export function AppShell({ context, product, contextMenu, groups, user, switcher, notifications, search, banner, children }: Props) {
  return (
    <div className="flex min-h-screen flex-1 bg-sidebar">
      {/* First stop for keyboard users: past the sidebar's links straight to the page. */}
      <a
        href="#main-content"
        className="sr-only focus-visible:not-sr-only focus-visible:fixed focus-visible:top-2 focus-visible:left-2 focus-visible:z-50 focus-visible:rounded-lg focus-visible:bg-card focus-visible:px-3 focus-visible:py-2 focus-visible:text-sm focus-visible:font-medium focus-visible:text-primary focus-visible:ring-2 focus-visible:ring-ring"
      >
        Skip to Content
      </a>
      <aside data-sidebar className="sticky top-0 hidden h-screen w-64 shrink-0 md:block">
        <SidebarContent context={context} product={product} groups={groups} switcher={switcher} notifications={notifications} />
      </aside>
      <div className="flex min-w-0 flex-1 flex-col">
        <header data-sidebar className="flex h-14 items-center justify-between gap-2 bg-sidebar px-3 md:hidden">
          <MobileNav>
            <SidebarContent context={context} product={product} groups={groups} switcher={switcher} />
          </MobileNav>
          <BrandLogo variant="light" product={product} eager className="h-11 w-auto" />
          <div className="flex items-center gap-1">
            {search && <ShowAt media="(max-width: 767.98px)">{search("sidebar")}</ShowAt>}
            {notifications ? <ShowAt media="(max-width: 767.98px)">{notifications}</ShowAt> : <span className="size-8" aria-hidden />}
          </div>
        </header>
        {banner && <div className="md:mt-2 md:mr-2">{banner}</div>}
        <main id="main-content" tabIndex={-1} data-search={search ? "" : undefined} className="flex flex-1 flex-col bg-background outline-none md:my-2 md:mr-2 md:rounded-[20px]">
          <div className="relative flex flex-1 flex-col p-5">
            <div data-profile className="absolute top-3 right-3 z-10 flex items-center gap-3 md:right-4">
              {search && <ShowAt media="(min-width: 768px)">{search("surface")}</ShowAt>}
              <div className="hidden max-w-52 lg:block">
                {contextMenu ?? (
                  <p className="flex h-10 items-center gap-2 px-1.5 text-sm font-medium text-foreground">
                    <Store aria-hidden className="size-4 shrink-0 text-muted-foreground" />
                    <span className="truncate">{context}</span>
                  </p>
                )}
              </div>
              <span aria-hidden className="hidden h-6 w-px bg-border lg:block" />
              <ProfileMenu user={user} />
            </div>
            <PageTransition>{children}</PageTransition>
          </div>
        </main>
      </div>
    </div>
  );
}

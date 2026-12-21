import Link from "next/link";
import { ArrowLeft } from "lucide-react";
import { Button } from "@bms-carvolf/ui/button";

/**
 * The top bar: page title (`text-2xl font-semibold`) and an optional short description, each on one line, in a bar across the top
 * of the content surface, with the profile menu pinned to its right by AppShell (the right
 * padding keeps the title clear of it, and grows when the shell also shows the search button). Page actions sit in a row under the bar, right-aligned,
 * primary action last. Must be the first thing a page renders: the bar's negative margins
 * cancel the content padding so it runs edge to edge.
 */
export function PageHeader({
  title,
  description,
  actions,
  back,
}: {
  title: string;
  /** Internal pages (a record, a create or edit form): where the back icon button goes. */
  back?: string;
  /** Text, or text with a status badge (e.g. <><Badge/> · Owner: …</>). */
  description?: React.ReactNode;
  /** Primary action goes last (right-most). */
  actions?: React.ReactNode;
}) {
  return (
    <>
      <div
        data-page-bar
        className="-mx-5 -mt-5 mb-4 border-b border-border bg-card px-5 py-5 pr-16 md:rounded-t-[20px] md:pr-72 lg:pr-96 md:in-data-search:pr-84 lg:in-data-search:pr-108"
      >
        <div className="flex items-start gap-3">
          {back && (
            <Button variant="outline" size="icon" asChild className="mt-0.5 shrink-0">
              <Link href={back} aria-label="Back">
                <ArrowLeft />
              </Link>
            </Button>
          )}
          <div className="min-w-0">
            <h1 className="truncate text-2xl font-semibold text-foreground">{title}</h1>
            {/* One line, always: a description longer than the bar is cut with "…" (full text on hover). Keep them short. */}
            {description && (
              <div className="mt-1 truncate text-sm text-muted-foreground [&>*]:align-middle" title={typeof description === "string" ? description : undefined}>
                {description}
              </div>
            )}
          </div>
        </div>
      </div>
      {actions && <div className="mb-4 flex flex-wrap items-center justify-end gap-2">{actions}</div>}
    </>
  );
}

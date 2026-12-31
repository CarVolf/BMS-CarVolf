"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import { Button } from "@bms-carvolf/ui/button";
import { Skeleton } from "@bms-carvolf/ui/skeleton";
import type { ActionResult } from "@bms-carvolf/core/lib/action";

const FAILED = "The list didn't load. Check your connection and try again.";

/**
 * Loads a form's long lists (the parts catalogue, services) when the form opens, through a guarded
 * read action, so the page behind it doesn't send them again after every save. Mounted with the
 * form: each opening reads fresh stock. Nothing inside shows until the list is here, because a part
 * picker with an empty list would offer to add a stocked part as an outside part.
 */
export function LoadOnOpen<T>({ load, label, children }: { load: () => Promise<ActionResult<T>>; label: string; children: (data: T) => ReactNode }) {
  const [state, setState] = useState<{ data: T } | { error: string } | null>(null);
  const [attempt, setAttempt] = useState(0);
  // The action is read once per attempt; callers may pass a new arrow function on every render.
  const latest = useRef(load);
  useEffect(() => {
    latest.current = load;
  });
  useEffect(() => {
    let current = true;
    latest
      .current()
      .then((r) => current && setState(r.ok ? { data: r.data } : { error: r.message }))
      .catch(() => current && setState({ error: FAILED }));
    return () => {
      current = false;
    };
  }, [attempt]);

  if (state && "data" in state) return children(state.data);
  if (state) {
    return (
      <div role="alert" className="flex flex-wrap items-center justify-between gap-3 rounded-md bg-background px-3 py-2 text-sm text-foreground">
        {state.error}
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={() => {
            setState(null);
            setAttempt((n) => n + 1);
          }}
        >
          Try Again
        </Button>
      </div>
    );
  }
  return (
    <div className="flex flex-col gap-4" aria-busy="true" role="status" aria-label={label}>
      <Skeleton className="h-10 w-full" />
      <Skeleton className="h-10 w-full" />
    </div>
  );
}

"use client";

import { createElement, useCallback, useEffect, useRef, useState, type ReactElement } from "react";
import { useRouter } from "next/navigation";
import { UnsavedChangesDialog } from "./unsaved-changes-dialog";
import { armGuard, guardArmed, resumeHistory, type PendingLeave } from "./unsaved-changes";

type Options = { title?: string; description?: string; keepLabel?: string; discardLabel?: string };

type Ask = { resolve: (discard: boolean) => void };

export type UnsavedChanges = {
  /** Ask before a custom close (a sheet's Cancel). Resolves true at once when nothing is dirty. */
  confirmDiscard: () => Promise<boolean>;
  /** Wrap an overlay's onOpenChange so closing it (×, Escape, scrim, Cancel) asks first. */
  guardOpenChange: <A extends unknown[]>(onOpenChange: (open: boolean, ...rest: A) => void) => (open: boolean, ...rest: A) => void;
  /** Call after a successful save that leaves the page; stays off until the form is clean again. */
  markSaved: () => void;
  /** The confirm dialog. Render it once in the form (inside the sheet's content for sheets). */
  dialog: ReactElement;
};

/**
 * Warn before unsaved work is lost: reload, tab close and external links get the browser's
 * prompt; in-app links and Back/Forward get the themed "Discard changes?" dialog and only
 * navigate once confirmed. Does nothing while `dirty` is false.
 *
 *   const unsaved = useUnsavedChanges(open && formState.isDirty && !pending);
 *   <Sheet open={open} onOpenChange={unsaved.guardOpenChange(onOpenChange)}>…{unsaved.dialog}…
 *
 * A save that redirects calls `markSaved()` first (or passes `dirty && !pending`), so saving
 * never prompts. Programmatic `router.push` and server-action redirects are not intercepted.
 */
export function useUnsavedChanges(dirty: boolean, opts?: Options): UnsavedChanges {
  const router = useRouter();
  const [saved, setSaved] = useState(false);
  // A clean form re-arms the guard for the next edit (state set during render, React's documented pattern).
  if (!dirty && saved) setSaved(false);
  const armed = guardArmed(dirty, saved);

  const [ask, setAsk] = useState<Ask | null>(null);
  const disarmRef = useRef<(() => void) | null>(null);

  const confirmDiscard = useCallback(
    () => (armed ? new Promise<boolean>((resolve) => setAsk({ resolve })) : Promise.resolve(true)),
    [armed],
  );

  useEffect(() => {
    if (!armed) return;
    const leave = (to: PendingLeave) =>
      setAsk({
        resolve: (discard) => {
          if (!discard) return;
          disarmRef.current?.();
          setSaved(true);
          if (to.kind === "link") router.push(to.href);
          else resumeHistory(to.delta);
        },
      });
    const disarm = armGuard({ ask: leave });
    disarmRef.current = disarm;
    return () => {
      disarm();
      disarmRef.current = null;
    };
  }, [armed, router]);

  const guardOpenChange = useCallback<UnsavedChanges["guardOpenChange"]>(
    (onOpenChange) =>
      (open, ...rest) => {
        if (open || !armed) return onOpenChange(open, ...rest);
        void confirmDiscard().then((discard) => discard && onOpenChange(false, ...rest));
      },
    [armed, confirmDiscard],
  );

  const markSaved = useCallback(() => setSaved(true), []);

  const answer = useCallback(
    (discard: boolean) => {
      ask?.resolve(discard);
      setAsk(null);
    },
    [ask],
  );

  const dialog = createElement(UnsavedChangesDialog, { open: ask !== null, onAnswer: answer, title: opts?.title, description: opts?.description, keepLabel: opts?.keepLabel, discardLabel: opts?.discardLabel });

  return { confirmDiscard, guardOpenChange, markSaved, dialog };
}

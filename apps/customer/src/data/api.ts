"use client";

import { useEffect, useEffectEvent, useState, useSyncExternalStore } from "react";
import { HttpApi } from "./http";
import { SampleApi } from "./sample";
import { DataError, type CustomerApi, type Session } from "./types";

function tabStorage(): Storage | null {
  try {
    return typeof window === "undefined" ? null : window.sessionStorage;
  } catch {
    return null; // Blocked by the browser's privacy settings.
  }
}

/** The sample implementation, for the Sample Controls and notes. Null when the site uses the real API. */
export const sampleApi: SampleApi | null = process.env.NEXT_PUBLIC_CUSTOMER_DATA === "live" ? null : new SampleApi(tabStorage());

/** What every screen uses. */
export const api: CustomerApi = sampleApi ?? new HttpApi();

const messageOf = (err: unknown) => (err instanceof DataError ? err.message : "Could not connect. Check your internet and try again.");

/** Null on the server and during hydration, when the browser's session isn't known yet. */
export const useSession = (): Session | null => useSyncExternalStore<Session | null>(api.subscribe, api.session, () => null);

export type Loaded<T> = { data?: T; error?: string; retry: () => void };

/**
 * Loads when the screen opens or `key` changes, and again quietly after any change to the data and when the
 * customer comes back to the page. `everyMs` also asks again while the page is open, for an answer from a garage.
 */
export function useLoad<T>(key: string, load: () => Promise<T>, everyMs?: number): Loaded<T> {
  const [result, setResult] = useState<{ key: string; data?: T; error?: string } | null>(null);
  const [attempt, setAttempt] = useState(0);
  const run = useEffectEvent(load);
  useEffect(() => {
    let latest = 0;
    let live = true;
    const go = () => {
      const mine = ++latest;
      const current = () => live && mine === latest;
      run().then(
        (data) => current() && setResult({ key, data }),
        // A failed quiet refresh keeps what is on the screen.
        (err) => current() && setResult((before) => (before?.key === key && before.data !== undefined ? before : { key, error: messageOf(err) })),
      );
    };
    const whenVisible = () => document.visibilityState === "visible" && go();
    go();
    const stop = api.subscribe(go);
    document.addEventListener("visibilitychange", whenVisible);
    const timer = everyMs ? setInterval(whenVisible, everyMs) : undefined;
    return () => {
      live = false;
      stop();
      document.removeEventListener("visibilitychange", whenVisible);
      clearInterval(timer);
    };
  }, [key, attempt, everyMs]);
  const mine = result?.key === key ? result : null;
  return {
    data: mine?.data,
    error: mine?.error,
    retry: () => {
      setResult(null);
      setAttempt((n) => n + 1);
    },
  };
}

/** One button's work: busy while it runs, with the reason if it fails. */
export function useAction() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function run(work: () => Promise<unknown>): Promise<boolean> {
    if (busy) return false;
    setBusy(true);
    setError(null);
    try {
      await work();
      return true;
    } catch (err) {
      setError(messageOf(err));
      return false;
    } finally {
      setBusy(false);
    }
  }
  return { busy, error, setError, run };
}

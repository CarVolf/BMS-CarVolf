"use server";

import { cookies } from "next/headers";
import { BRANCH_COOKIE, GARAGE_COOKIE, getContext } from "../auth/session";

const COOKIE = { httpOnly: true, sameSite: "lax" as const, secure: process.env.NODE_ENV === "production", path: "/", maxAge: 60 * 60 * 24 * 365 };

/**
 * Switch the header branch. Only branches the user can see are accepted. `goHome`: the branch uses
 * other product lines, so the open page may not exist there.
 */
export async function setActiveBranch(branchId: string) {
  const ctx = await getContext();
  const next = ctx?.branches.find((b) => b.id === branchId);
  if (!ctx || !next) return { ok: false as const };
  const current = ctx.branches.find((b) => b.id === ctx.branch?.id);
  (await cookies()).set(BRANCH_COOKIE, branchId, COOKIE);
  return { ok: true as const, goHome: current?.products.join() !== next.products.join() };
}

/** Switch garage for people who work at more than one. */
export async function setActiveGarage(garageId: string) {
  const ctx = await getContext();
  if (!ctx?.memberships.some((m) => m.garageId === garageId)) return { ok: false as const };
  const store = await cookies();
  store.set(GARAGE_COOKIE, garageId, COOKIE);
  store.delete(BRANCH_COOKIE);
  return { ok: true as const };
}

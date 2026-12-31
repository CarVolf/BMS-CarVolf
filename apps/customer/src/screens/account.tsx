"use client";

import Link from "next/link";
import { LogOut, Plus } from "lucide-react";
import { useState } from "react";
import { Page } from "@/components/shell";
import { Confirm, Empty, ErrorText, Loadable, PageTitle, Plate, SectionTitle, TextField } from "@/components/ui";
import { api, useAction, useLoad, useSession } from "@/data/api";
import type { Vehicle } from "@/data/types";
import { carName } from "@/lib/cars";
import { displayMobile, displayRegistration, NAME_MAX, nameError } from "@/lib/validation";

export function Account() {
  const session = useSession();
  const vehicles = useLoad("vehicles", () => api.vehicles());
  const [removing, setRemoving] = useState<Vehicle | null>(null);
  const [deleting, setDeleting] = useState(false);
  const remove = useAction();
  const current = useAction();
  const del = useAction();
  const leave = useAction();
  if (session?.state !== "signed_in") return null;
  const { name, mobile } = session.customer;
  return (
    <Page>
      <PageTitle title="Account" />
      <div className="grid items-start gap-x-8 lg:grid-cols-2">
        <section>
          <h2 className="mb-2.5 text-[16px]">Your Details</h2>
          <Details name={name} mobile={mobile} />
          <button type="button" className="btn btn-outline mt-4 w-full" disabled={leave.busy} onClick={() => void leave.run(() => api.signOut())}><LogOut aria-hidden size={18} />Sign Out</button>
          <ErrorText>{leave.error}</ErrorText>
        </section>
        <section className="mt-7 lg:mt-0">
          <h2 className="mb-2.5 text-[16px]">Your Vehicles</h2>
          <Loadable of={vehicles} rows={1}>
            {(list) => (
              <div className="space-y-3">
                {!list.length && <Empty title="No vehicles yet">Add your car to book a service.</Empty>}
                {list.map((v, i) => (
                  <div key={v.id} className="card">
                    <div className="flex flex-wrap items-center justify-between gap-3">
                      <div><h3>{carName(v)}</h3><p className="text-soft">{[v.fuel, v.year].filter(Boolean).join(", ")}{i === 0 && list.length > 1 ? ". Shown on Home" : ""}</p></div>
                      <Plate registration={v.registration} size={18} />
                    </div>
                    <div className="mt-3 flex gap-5 border-t border-line pt-2 font-semibold">
                      {i > 0 && <button type="button" className="min-h-11" disabled={current.busy} onClick={() => void current.run(() => api.makeCurrent(v.id))}>Show on Home</button>}
                      <button type="button" className="min-h-11 text-bad" onClick={() => { remove.setError(null); setRemoving(v); }}>Remove</button>
                    </div>
                  </div>
                ))}
                <ErrorText>{current.error}</ErrorText>
                <Link href="/vehicles/new" className="btn btn-outline w-full"><Plus aria-hidden size={18} />Add Vehicle</Link>
              </div>
            )}
          </Loadable>
        </section>
      </div>
      <SectionTitle>Delete Account</SectionTitle>
      <p className="max-w-[60ch] text-soft">This removes your sign-in, vehicles and links to garages. A garage keeps its own invoices and job records.</p>
      <button type="button" className="mt-2 min-h-11 font-semibold text-bad" onClick={() => setDeleting(true)}>Delete Account</button>

      <Confirm open={removing !== null} onOpenChange={(o) => !o && setRemoving(null)} title={removing ? `Remove ${carName(removing)}?` : ""} text={removing ? `${displayRegistration(removing.registration)} is removed from your account. Past appointments stay.` : ""} keep="Keep It" confirm={remove.busy ? "Removing" : "Remove"} busy={remove.busy} error={remove.error}
        onConfirm={async () => { if (removing && (await remove.run(() => api.removeVehicle(removing.id)))) setRemoving(null); }} />
      <Confirm open={deleting} onOpenChange={setDeleting} title="Delete your account?" text="This can't be undone. Upcoming appointments are removed too." keep="Keep Account" confirm={del.busy ? "Deleting" : "Delete Account"} busy={del.busy} error={del.error}
        onConfirm={() => void del.run(() => api.deleteAccount())} />
    </Page>
  );
}

function Details({ name, mobile }: { name: string; mobile: string }) {
  const [editing, setEditing] = useState(false);
  const [value, setValue] = useState(name);
  const { busy, error, setError, run } = useAction();
  if (!editing) {
    return (
      <div className="card flex items-center justify-between gap-3">
        <div className="min-w-0"><h3 className="break-words">{name}</h3><p className="num text-soft">+91 {displayMobile(mobile)}</p></div>
        <button type="button" className="min-h-11 px-2 font-semibold underline underline-offset-4" onClick={() => { setValue(name); setError(null); setEditing(true); }}>Edit Name</button>
      </div>
    );
  }
  return (
    <form method="post" noValidate className="card" onSubmit={async (e) => {
      e.preventDefault();
      const wrong = nameError(value);
      if (wrong) return setError(wrong);
      if (await run(() => api.saveName(value))) setEditing(false);
    }}>
      <TextField label="Full Name" name="name" autoComplete="name" autoFocus maxLength={NAME_MAX} value={value} error={error} onChange={(e) => { setValue(e.target.value); setError(null); }} />
      <div className="mt-4 grid grid-cols-2 gap-2.5"><button type="button" className="btn btn-outline" onClick={() => setEditing(false)}>Cancel</button><button className="btn min-h-[46px]! text-[15px]!" disabled={busy}>{busy ? "Saving" : "Save Name"}</button></div>
    </form>
  );
}

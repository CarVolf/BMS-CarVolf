"use client";

import Link from "next/link";
import { LogOut, Plus } from "lucide-react";
import { useState } from "react";
import { Page } from "@/components/shell";
import { Confirm, Empty, ErrorText, Loadable, PageTitle, Plate, SectionTitle } from "@/components/ui";
import { MobileField, NameField } from "@/components/detail-fields";
import { api, useAction, useLoad, useSession } from "@/data/api";
import type { Customer, Vehicle } from "@/data/types";
import { carName } from "@/lib/cars";
import { displayMobile, displayRegistration, mobileError, nameError, normaliseMobile } from "@/lib/validation";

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
  const { customer } = session;
  return (
    <Page>
      <PageTitle title="Account" />
      <div className="grid items-start gap-x-8 lg:grid-cols-2">
        <section>
          <h2 className="mb-2.5 text-[16px]">Your Details</h2>
          <Details customer={customer} />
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

function Details({ customer }: { customer: Customer }) {
  const [editing, setEditing] = useState(false);
  return editing ? <EditDetails customer={customer} onClose={() => setEditing(false)} /> : (
    <div className="card flex items-center justify-between gap-3">
      <div className="min-w-0">
        <h3 className="break-words">{customer.name}</h3>
        <p className="break-words text-soft">{customer.email}</p>
        <p className="num text-soft">+91 {displayMobile(customer.mobile)}</p>
      </div>
      <button type="button" className="min-h-11 px-2 font-semibold underline underline-offset-4" onClick={() => setEditing(true)}>Edit</button>
    </div>
  );
}

function EditDetails({ customer, onClose }: { customer: Customer; onClose: () => void }) {
  const [name, setName] = useState(customer.name);
  const [mobile, setMobile] = useState(displayMobile(customer.mobile));
  const [wrong, setWrong] = useState<{ name?: string | null; mobile?: string | null }>({});
  const { busy, error, run } = useAction();
  return (
    <form method="post" noValidate className="card space-y-4" onSubmit={async (e) => {
      e.preventDefault();
      const w = { name: nameError(name), mobile: mobileError(mobile) };
      setWrong(w);
      if (w.name || w.mobile) return;
      if (await run(() => api.saveDetails({ name, mobile: normaliseMobile(mobile) }))) onClose();
    }}>
      <NameField value={name} error={wrong.name} onChange={(v) => { setName(v); setWrong({ ...wrong, name: null }); }} />
      <MobileField value={mobile} error={wrong.mobile} onChange={(v) => { setMobile(v); setWrong({ ...wrong, mobile: null }); }} />
      <ErrorText>{error}</ErrorText>
      <div className="grid grid-cols-2 gap-2.5"><button type="button" className="btn btn-outline" onClick={onClose}>Cancel</button><button className="btn min-h-[46px]! text-[15px]!" disabled={busy}>{busy ? "Saving" : "Save"}</button></div>
    </form>
  );
}

"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { Page } from "@/components/shell";
import { ChipGroup, ErrorText, PageTitle, Plate, SelectField, TextField } from "@/components/ui";
import { api, useAction } from "@/data/api";
import { FUELS, type Fuel } from "@/data/types";
import { MAKES, modelsOf } from "@/lib/cars";
import { displayRegistration, registrationError } from "@/lib/validation";

export function AddVehicle({ garageId }: { garageId?: string }) {
  const router = useRouter();
  const [registration, setRegistration] = useState("");
  const [make, setMake] = useState("");
  const [model, setModel] = useState("");
  const [fuel, setFuel] = useState<Fuel>("Petrol");
  const [errors, setErrors] = useState<{ registration?: string | null; make?: string; model?: string }>({});
  const { busy, error, run } = useAction();
  return (
    <Page narrow>
      <PageTitle title="Add Vehicle" back={{ href: garageId ? `/garages/${encodeURIComponent(garageId)}` : "/", label: garageId ? "the garage" : "Home" }} />
      <div aria-hidden className="mb-6 grid h-[116px] place-items-center rounded-card bg-brand">
        <span className={registration ? "" : "opacity-40"}><Plate registration={registration || "RJ14CB7781"} size={32} /></span>
      </div>
      <form
        method="post"
        noValidate
        className="space-y-4"
        onSubmit={async (e) => {
          e.preventDefault();
          const wrong = { registration: registrationError(registration), make: make ? undefined : "Choose the make.", model: model ? undefined : "Choose the model." };
          setErrors(wrong);
          if (wrong.registration || wrong.make || wrong.model) return;
          if (await run(() => api.addVehicle({ registration, make, model, fuel }))) router.replace(garageId ? `/garages/${encodeURIComponent(garageId)}/book` : "/");
        }}
      >
        <TextField label="Registration Number" name="registration" autoComplete="off" autoCapitalize="characters" spellCheck={false} maxLength={16} placeholder="RJ 14 CB 7781" className="uppercase placeholder:normal-case" value={registration} error={errors.registration}
          onChange={(e) => { setRegistration(e.target.value); setErrors({ ...errors, registration: null }); }} onBlur={() => setRegistration(displayRegistration(registration))} />
        <SelectField label="Make" placeholder="Choose the make" options={MAKES} value={make} error={errors.make} onChange={(v) => { setMake(v); setModel(""); setErrors({ ...errors, make: undefined }); }} />
        <SelectField label="Model" placeholder={make ? "Choose the model" : "Choose the make first"} options={modelsOf(make)} value={model} disabled={!make} error={errors.model} onChange={(v) => { setModel(v); setErrors({ ...errors, model: undefined }); }} />
        <ChipGroup legend="Fuel" name="fuel" value={fuel} onChange={setFuel} options={FUELS.map((f) => ({ value: f, label: f }))} />
        <ErrorText>{error}</ErrorText>
        <button className="btn mt-3 w-full sm:w-auto sm:min-w-[260px]" disabled={busy}>{busy ? "Saving" : "Save Vehicle"}</button>
      </form>
    </Page>
  );
}

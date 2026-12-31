import { beforeEach, describe, expect, it } from "vitest";
import { SampleApi } from "@/data/sample";
import { past, timeline, upcoming } from "@/lib/appointment";

const NOW = "2026-12-31T18:00"; // Thursday
const booking = { garageId: "shree-auto-care", branchId: "shree-auto-care-main", vehicleId: "vehicle-1", serviceIds: ["periodic"], preferredTime: "2027-01-02T10:00" };
let api: SampleApi;
const signIn = (a = api) => a.verifyCode(" Ramesh@Example.com ", "123456");

beforeEach(() => {
  api = new SampleApi(null, () => NOW, 0);
});

describe("sign-in", () => {
  it("asks a new customer for a name, then signs in", async () => {
    await api.verifyCode("Asha@Example.com", "123456");
    expect(api.session().state).toBe("needs_details");
    await expect(api.vehicles()).rejects.toThrow("Sign in again.");
    await expect(api.saveDetails({ name: "Asha Verma", mobile: "9000000001" })).rejects.toThrow("Agree");
    await api.saveDetails({ name: " Asha Verma ", mobile: "+91 90000 00001", consentVersion: "v1" });
    expect(api.session()).toEqual({ state: "signed_in", customer: { email: "asha@example.com", mobile: "9000000001", name: "Asha Verma" } });
    expect(await api.appointments()).toEqual([]);
  });
  it("fills in what Google knows, and still needs a number and consent", async () => {
    await api.signInWithGoogle("token");
    expect(api.session()).toMatchObject({ state: "needs_details", customer: { name: "Asha Verma", mobile: "" } });
    await expect(api.saveDetails({ name: "Asha Verma", mobile: "", consentVersion: "v1" })).rejects.toThrow("mobile number");
  });
  it("refuses an incomplete code", async () => {
    await expect(api.verifyCode("ramesh@example.com", "123")).rejects.toThrow("6-digit");
  });
  it("leaves nothing behind after signing out or deleting", async () => {
    await signIn();
    await api.deleteAccount();
    expect(api.session().state).toBe("signed_out");
    await expect(api.appointments()).rejects.toThrow("Sign in again.");
  });
  it("survives a reload, and unreadable storage", async () => {
    let saved: string | null = null;
    const store = { getItem: () => saved, setItem: (_: string, v: string) => void (saved = v) };
    await signIn(new SampleApi(store, () => NOW, 0));
    expect(new SampleApi(store, () => NOW, 0).session().state).toBe("signed_in");
    saved = "{broken";
    expect(new SampleApi(store, () => NOW, 0).session().state).toBe("signed_out");
  });
});

describe("booking", () => {
  beforeEach(() => signIn());
  it("starts as a request that only the garage confirms", async () => {
    const a = await api.requestAppointment(booking);
    expect(a.status).toBe("requested");
    expect(timeline(a)[1].title).toBe("Waiting for the garage");
    expect(api.garageResponds(a.id, "confirmed").confirmedFor).toBe("2027-01-02T10:00");
    expect(api.garageResponds(a.id, "checked_in").status).toBe("checked_in");
    await expect(api.cancelAppointment(a.id, "Other")).rejects.toThrow("already checked in");
  });
  it("refuses no service, a closed day and an unknown car", async () => {
    await expect(api.requestAppointment({ ...booking, serviceIds: [] })).rejects.toThrow("at least one service");
    await expect(api.requestAppointment({ ...booking, preferredTime: "2027-01-03T10:00" })).rejects.toThrow("closed");
    await expect(api.requestAppointment({ ...booking, vehicleId: "x" })).rejects.toThrow("vehicle");
  });
  it("offers only what the chosen branch does", async () => {
    const b = { ...booking, garageId: "marwar-car-care", branchId: "marwar-car-care-ratanada", serviceIds: ["ac"] };
    await expect(api.requestAppointment(b)).rejects.toThrow("at least one service");
    expect((await api.requestAppointment({ ...b, serviceIds: ["periodic"], preferredTime: "2027-01-04T12:00" })).garage.area).toBe("Ratanada");
  });
  it("needs the problem where the garage lists no services", async () => {
    const b = { ...booking, garageId: "balaji-motor-works", branchId: "balaji-motor-works-main", serviceIds: [] };
    await expect(api.requestAppointment(b)).rejects.toThrow("Describe");
    expect((await api.requestAppointment({ ...b, problem: "Clutch slips on slopes" })).problem).toBe("Clutch slips on slopes");
  });
  it("sorts upcoming and past, and keeps the cancel reason", async () => {
    await api.cancelAppointment("a1", "Change of plans");
    const all = await api.appointments();
    expect(upcoming(all)).toEqual([]);
    expect(past(all)[0]).toMatchObject({ id: "a1", cancelReason: "Change of plans" });
  });
});

describe("vehicles", () => {
  beforeEach(() => signIn());
  it("refuses the same car twice and shows the newest first", async () => {
    const car = { registration: "MH 12 AB 3456", make: "Tata", model: "Nexon", fuel: "Diesel" as const };
    const added = await api.addVehicle(car);
    await expect(api.addVehicle({ ...car, registration: "mh12ab3456" })).rejects.toThrow("already added");
    expect((await api.vehicles())[0].id).toBe(added.id);
    await api.makeCurrent("vehicle-1");
    expect((await api.vehicles())[0].id).toBe("vehicle-1");
  });
  it("keeps a car that has an active appointment", async () => {
    await expect(api.removeVehicle("vehicle-1")).rejects.toThrow("Cancel the appointment first");
  });
});

it("finds garages by city, pincode and type of work", async () => {
  expect(await api.searchGarages("jaipur", null)).toHaveLength(4);
  expect((await api.searchGarages("302029", null))[0].name).toBe("Balaji Motor Works");
  expect(await api.searchGarages("Jaipur", "Body work")).toHaveLength(1);
  expect(await api.searchGarages("Mumbai", null)).toEqual([]);
});

import { canBecome, isActive, STATUS_LABEL } from "@/lib/appointment";
import { isBookable } from "@/lib/garage";
import { indiaNow } from "@/lib/time";
import { emailError, mobileError, nameError, normaliseEmail, normaliseMobile, normaliseRegistration, problemError, registrationError } from "@/lib/validation";
import { GARAGES, garageSnapshot, GOOGLE, RETURNING, sampleAppointments, VEHICLES, vehicleSnapshot } from "./sample-data";
import { DataError, type Appointment, type AppointmentStatus, type Customer, type CustomerApi, type Session, type Vehicle } from "./types";

type State = { session: Session; vehicles: Vehicle[]; appointments: Appointment[]; nextId: number };
type Store = Pick<Storage, "getItem" | "setItem">;

const KEY = "carvolf-customer-sample-2";
const EMPTY: State = { session: { state: "signed_out" }, vehicles: [], appointments: [], nextId: 1 };

/**
 * Stands in for the server. Nothing leaves the browser: state sits in this tab's session storage, so it
 * survives a reload and goes when the tab closes. It applies the rules the real server will, so screens
 * meet the same refusals. Any 6-digit code signs in.
 */
export class SampleApi implements CustomerApi {
  private state: State;
  private listeners = new Set<() => void>();

  constructor(private store: Store | null = null, private now: () => string = indiaNow, private latency = 300) {
    this.state = EMPTY;
    try {
      const saved = store?.getItem(KEY);
      if (saved) this.state = JSON.parse(saved) as State;
    } catch {
      // Unreadable or blocked storage: start signed out.
    }
  }

  session = () => this.state.session;
  reloadSession = async () => {};
  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => void this.listeners.delete(listener);
  };

  private set(change: Partial<State>) {
    this.state = { ...this.state, ...change };
    try {
      this.store?.setItem(KEY, JSON.stringify(this.state));
    } catch {
      // Storage full or blocked: carry on in memory.
    }
    this.listeners.forEach((l) => l());
  }

  private call = () => new Promise<void>((done) => setTimeout(done, this.latency));
  private refuse(message: string): never {
    throw new DataError(message);
  }
  private check(error: string | null) {
    if (error) this.refuse(error);
  }
  private requireSignedIn() {
    if (this.state.session.state !== "signed_in") this.refuse("Sign in again.");
  }

  async requestCode(email: string) {
    await this.call();
    this.check(emailError(email));
  }

  async verifyCode(email: string, code: string) {
    await this.call();
    this.check(emailError(email));
    if (!/^[0-9]{6}$/.test(code)) this.refuse("Enter the 6-digit code.");
    this.enter({ email: normaliseEmail(email), mobile: "", name: "" });
  }

  /** Nothing is asked of Google: any token signs in the sample Google customer. */
  async signInWithGoogle(idToken: string) {
    await this.call();
    if (!idToken) this.refuse("Google didn't finish the sign-in. Try again.");
    this.enter({ ...GOOGLE });
  }

  private enter(customer: Customer) {
    if (customer.email === RETURNING.email) this.set({ session: { state: "signed_in", customer: { ...RETURNING } }, vehicles: VEHICLES, appointments: sampleAppointments(this.now()) });
    else this.set({ ...EMPTY, session: { state: "needs_details", customer } });
  }

  async saveDetails({ name, mobile, consentVersion }: Parameters<CustomerApi["saveDetails"]>[0]) {
    await this.call();
    this.check(nameError(name) ?? mobileError(mobile));
    const s = this.state.session;
    if (s.state !== "signed_in" && s.state !== "needs_details") this.refuse("Sign in again.");
    if (s.state === "needs_details" && !consentVersion) this.refuse("Agree to how CarVolf uses your details first.");
    this.set({ session: { state: "signed_in", customer: { email: s.customer.email, name: name.trim(), mobile: normaliseMobile(mobile) } } });
  }

  async signOut() {
    this.set(EMPTY);
  }

  async deleteAccount() {
    await this.call();
    this.requireSignedIn();
    this.set(EMPTY);
  }

  async vehicles() {
    await this.call();
    this.requireSignedIn();
    return this.state.vehicles;
  }

  async addVehicle(v: Parameters<CustomerApi["addVehicle"]>[0]) {
    await this.call();
    this.requireSignedIn();
    this.check(registrationError(v.registration));
    if (!v.make || !v.model) this.refuse("Choose the make and model.");
    const registration = normaliseRegistration(v.registration);
    if (this.state.vehicles.some((x) => x.registration === registration)) this.refuse("You have already added this vehicle.");
    const added: Vehicle = { ...v, registration, id: `v${this.state.nextId}` };
    this.set({ vehicles: [added, ...this.state.vehicles], nextId: this.state.nextId + 1 });
    return added;
  }

  async makeCurrent(id: string) {
    await this.call();
    this.requireSignedIn();
    this.set({ vehicles: [...this.state.vehicles].sort((a, b) => Number(b.id === id) - Number(a.id === id)) });
  }

  async removeVehicle(id: string) {
    await this.call();
    this.requireSignedIn();
    if (this.state.appointments.some((a) => a.vehicle.id === id && isActive(a.status))) this.refuse("This vehicle has an appointment. Cancel the appointment first.");
    this.set({ vehicles: this.state.vehicles.filter((v) => v.id !== id) });
  }

  async searchGarages(query: string, category: Parameters<CustomerApi["searchGarages"]>[1]) {
    await this.call();
    const q = query.trim().toLowerCase();
    return GARAGES.filter((g) => (!category || g.categories.includes(category)) && (!q || [g.name, ...g.branches.flatMap((b) => [b.city, b.area, b.pincode])].some((t) => t.toLowerCase().includes(q))));
  }

  private findGarage(id: string) {
    const g = GARAGES.find((x) => x.id === id);
    if (!g) throw new DataError("This garage no longer takes bookings.", "not_found");
    return g;
  }

  async garage(id: string) {
    await this.call();
    return this.findGarage(id);
  }

  async yourGarage() {
    await this.call();
    const last = [...this.state.appointments].sort((a, b) => b.requestedAt.localeCompare(a.requestedAt))[0];
    return GARAGES.find((g) => g.id === last?.garage.id) ?? null;
  }

  async registerWithGarage(id: string) {
    await this.call();
    this.requireSignedIn();
    this.findGarage(id);
  }

  private find(id: string) {
    this.requireSignedIn();
    const a = this.state.appointments.find((x) => x.id === id);
    if (!a) throw new DataError("This appointment was not found.", "not_found");
    return a;
  }

  async appointments() {
    await this.call();
    this.requireSignedIn();
    return this.state.appointments;
  }

  async appointment(id: string) {
    await this.call();
    return this.find(id);
  }

  async requestAppointment(b: Parameters<CustomerApi["requestAppointment"]>[0]) {
    await this.call();
    this.requireSignedIn();
    const garage = this.findGarage(b.garageId);
    const vehicle = this.state.vehicles.find((v) => v.id === b.vehicleId);
    if (!vehicle) this.refuse("Choose a vehicle.");
    const branch = garage.branches.find((x) => x.id === b.branchId);
    if (!branch) this.refuse("This branch no longer takes bookings. Choose another.");
    const services = garage.services.filter((s) => b.serviceIds.includes(s.id) && branch.serviceIds.includes(s.id)).map((s) => s.name);
    if (branch.serviceIds.length) {
      if (!services.length) this.refuse("Choose at least one service.");
    } else this.check(problemError(b.problem ?? ""));
    const now = this.now();
    if (!isBookable({ hours: branch.hours, holidays: garage.holidays }, b.preferredTime, now)) this.refuse("The garage is closed at that time. Choose another.");
    const added: Appointment = {
      id: `r${this.state.nextId}`, garage: garageSnapshot(garage, branch), vehicle: vehicleSnapshot(vehicle), services,
      problem: branch.serviceIds.length ? undefined : b.problem?.trim(),
      requestedFor: b.preferredTime, status: "requested", requestedAt: now,
    };
    this.set({ appointments: [...this.state.appointments, added], nextId: this.state.nextId + 1 });
    return added;
  }

  async cancelAppointment(id: string, reason: Parameters<CustomerApi["cancelAppointment"]>[1]) {
    await this.call();
    return this.change(id, "cancelled", { closedAt: this.now(), cancelledBy: "customer", cancelReason: reason });
  }

  /** Not part of CustomerApi: plays the garage's side, so the whole flow can be tried without a garage. */
  garageResponds(id: string, status: Extract<AppointmentStatus, "confirmed" | "declined" | "checked_in" | "no_show">) {
    const a = this.find(id);
    const now = this.now();
    return this.change(id, status,
      status === "confirmed" ? { confirmedAt: now, confirmedFor: a.requestedFor }
      : status === "declined" ? { closedAt: now, declineReason: "Fully booked that day" }
      : { closedAt: now });
  }

  private change(id: string, status: AppointmentStatus, change: Partial<Appointment>) {
    const a = this.find(id);
    if (!canBecome(a.status, status)) this.refuse(`This appointment is already ${STATUS_LABEL[a.status].toLowerCase()}.`);
    const changed = { ...a, ...change, status };
    this.set({ appointments: this.state.appointments.map((x) => (x.id === id ? changed : x)) });
    return changed;
  }
}

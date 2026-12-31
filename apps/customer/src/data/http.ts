import { DataError, type Appointment, type CustomerApi, type Garage, type Session, type Vehicle } from "./types";

const OFFLINE = "Could not connect. Check your internet and try again.";

/** The API sends null where the site leaves a field out. */
const appointment = (a: Record<string, unknown>) => Object.fromEntries(Object.entries(a).filter(([, v]) => v !== null)) as unknown as Appointment;

/** Talks to CarVolf-API through this site's own server (src/server/api-proxy.ts), which holds the sign-in. */
export class HttpApi implements CustomerApi {
  private current: Session | null = null;
  private listeners = new Set<() => void>();
  private started = false;
  /** The last booking whose answer never arrived: sending the same one again must not book twice. */
  private unanswered: { body: string; key: string } | null = null;

  constructor(private send: typeof fetch = (...args) => fetch(...args)) {}

  session = () => this.current;
  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    if (!this.started) {
      this.started = true;
      void this.reloadSession();
    }
    return () => void this.listeners.delete(listener);
  };

  private changed(session?: Session) {
    if (session) this.current = session;
    this.listeners.forEach((l) => l());
  }

  private async call<T>(method: string, path: string, body?: unknown, headers?: Record<string, string>): Promise<T> {
    let status: number;
    let json: { data?: T; error?: { code?: string; message?: string } };
    try {
      const r = await this.send(`/api/${path}`, { method, headers: { ...(body !== undefined && { "content-type": "application/json" }), ...headers }, body: body === undefined ? undefined : JSON.stringify(body) });
      status = r.status;
      json = await r.json();
    } catch {
      throw new DataError(OFFLINE, "unavailable");
    }
    if (status < 400) return json.data as T;
    const message = json.error?.message ?? OFFLINE;
    if (status === 401) {
      if (this.current?.state !== "signed_out") this.changed({ state: "signed_out" });
      throw new DataError(message);
    }
    // The same request is still being handled: there is no answer yet, so this isn't a refusal.
    if (json.error?.code === "request_in_progress") throw new DataError(message, "unavailable");
    throw new DataError(message, status === 404 ? "not_found" : status >= 500 ? "unavailable" : "rejected");
  }

  private signedInAs(v: { state: "signed_in" | "needs_details"; customer: { email: string; mobile: string | null; name: string | null } }) {
    this.changed({ state: v.state, customer: { email: v.customer.email, mobile: v.customer.mobile ?? "", name: v.customer.name ?? "" } });
  }

  reloadSession = async () => {
    try {
      this.signedInAs(await this.call("GET", "me"));
    } catch (err) {
      if (this.current?.state !== "signed_out") this.changed({ state: "unavailable", message: err instanceof DataError ? err.message : OFFLINE });
    }
  };

  requestCode = (email: string) => this.call<void>("POST", "auth/code", { email });
  async verifyCode(email: string, code: string) {
    this.signedInAs(await this.call("POST", "auth/verify", { email, code }));
  }
  async signInWithGoogle(idToken: string) {
    this.signedInAs(await this.call("POST", "auth/google", { idToken }));
  }
  async saveDetails(d: Parameters<CustomerApi["saveDetails"]>[0]) {
    this.signedInAs(await this.call("PATCH", "me", d));
  }
  async signOut() {
    await this.call("POST", "auth/sign-out");
    this.changed({ state: "signed_out" });
  }
  async deleteAccount() {
    await this.call("DELETE", "me");
    this.changed({ state: "signed_out" });
  }

  vehicles = () => this.call<Vehicle[]>("GET", "vehicles");
  async addVehicle(v: Parameters<CustomerApi["addVehicle"]>[0]) {
    const added = await this.call<Vehicle>("POST", "vehicles", v);
    this.changed();
    return added;
  }
  async makeCurrent(id: string) {
    await this.call("POST", `vehicles/${id}/current`);
    this.changed();
  }
  async removeVehicle(id: string) {
    await this.call("DELETE", `vehicles/${id}`);
    this.changed();
  }

  searchGarages = (query: string, category: Parameters<CustomerApi["searchGarages"]>[1]) => this.call<Garage[]>("POST", "garages/search", { query, category });
  garage = (id: string) => this.call<Garage>("GET", `garages/${encodeURIComponent(id)}`);
  yourGarage = () => this.call<Garage | null>("GET", "garages/recent");
  registerWithGarage = (id: string) => this.call<void>("POST", `garages/${encodeURIComponent(id)}/registration`, {});

  appointments = async () => (await this.call<Record<string, unknown>[]>("GET", "appointments")).map(appointment);
  appointment = async (id: string) => appointment(await this.call("GET", `appointments/${encodeURIComponent(id)}`));
  async requestAppointment(b: Parameters<CustomerApi["requestAppointment"]>[0]) {
    const body = JSON.stringify(b);
    const key = this.unanswered?.body === body ? this.unanswered.key : crypto.randomUUID();
    this.unanswered = { body, key };
    try {
      const made = appointment(await this.call("POST", "appointments", b, { "idempotency-key": key }));
      this.unanswered = null;
      this.changed();
      return made;
    } catch (err) {
      // Answered with a refusal: the next try is a new one, or the API would repeat the refusal.
      if (err instanceof DataError && err.kind !== "unavailable") this.unanswered = null;
      throw err;
    }
  }
  async cancelAppointment(id: string, reason: string) {
    const a = appointment(await this.call("POST", `appointments/${encodeURIComponent(id)}/cancel`, { reason }));
    this.changed();
    return a;
  }
}

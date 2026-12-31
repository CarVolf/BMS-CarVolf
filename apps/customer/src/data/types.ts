/** `email` is who they are, proven by a code or by Google. `mobile` is the ten digits, without +91, and nobody checks it. */
export type Customer = { email: string; mobile: string; name: string };

export const FUELS = ["Petrol", "Diesel", "CNG", "Electric"] as const;
export type Fuel = (typeof FUELS)[number];

/** `registration` is stored without spaces ("RJ14CB7781"); show it with displayRegistration. */
export type NewVehicle = { registration: string; make: string; model: string; fuel: Fuel };
export type Vehicle = NewVehicle & { id: string; year?: number };

export const CATEGORIES = ["Periodic", "AC", "Brakes", "Body work", "Tyres", "Engine"] as const;
export type Category = (typeof CATEGORIES)[number];

/** Null price: the garage gave none, or keeps prices to itself. priceLabel decides what is shown. */
export type GarageService = { id: string; name: string; minutes: number; pricePaise: number | null; priceIncludesTax: boolean | null; /** The price differs by car size, and this is the lowest. */ priceFrom?: boolean };

export const DAYS = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"] as const;
export type Day = (typeof DAYS)[number];
export type BusinessHours = Record<Day, { open: boolean; from: string; to: string }>;
export type Holiday = { day: string; name: string };

/** Any of the texts can be empty: garages don't always fill them in. */
export type Place = { area: string; city: string; pincode: string; address: string; phone: string; hours: BusinessHours };
export type Branch = Place & { id: string; name: string; serviceIds: string[] };

/**
 * The garage's own place is its main branch (`branchId`). `services` covers every branch; each branch says
 * which it offers. None at all means the customer describes the problem.
 */
export type Garage = Place & {
  id: string;
  name: string;
  branchId: string;
  branches: Branch[];
  holidays: Holiday[];
  categories: Category[];
  offers: string;
  services: GarageService[];
  showPrices: boolean;
};

export type AppointmentStatus = "requested" | "confirmed" | "declined" | "cancelled" | "checked_in" | "no_show";

export const CANCEL_REASONS = ["Change of plans", "The time does not suit me", "Going to another garage", "The car is already fixed", "Booked by mistake", "Other"] as const;
export type CancelReason = (typeof CANCEL_REASONS)[number];

/** Garage and vehicle are kept with the appointment, so it still reads right if either changes later. */
export type Appointment = {
  id: string;
  garage: { id: string; name: string; area: string; city: string; address: string; phone: string };
  /** As booked. `id` is null once the vehicle is removed from the account. */
  vehicle: { id: string | null; registration: string; name: string };
  services: string[];
  problem?: string;
  requestedFor: string;
  status: AppointmentStatus;
  requestedAt: string;
  confirmedFor?: string;
  confirmedAt?: string;
  closedAt?: string;
  cancelledBy?: "customer" | "garage";
  /** Only the customer's own reason. */
  cancelReason?: string;
  declineReason?: string;
};

export type BookingRequest = { garageId: string; branchId: string; vehicleId: string; serviceIds: string[]; problem?: string; preferredTime: string };

export type Session =
  | { state: "signed_out" }
  /** They proved their email, but a name, a mobile number or their consent is missing. What is known fills the form. */
  | { state: "needs_details"; customer: Customer }
  | { state: "signed_in"; customer: Customer }
  /** Who is signed in couldn't be read, for example without a connection. */
  | { state: "unavailable"; message: string };

/** `message` is written for the customer and can be shown as it is. */
export class DataError extends Error {
  constructor(message: string, readonly kind: "unavailable" | "rejected" | "not_found" = "rejected") {
    super(message);
  }
}

/**
 * Everything the screens know about data. http.ts talks to CarVolf-API through this site's own server;
 * sample.ts keeps made-up data in the browser. Every call fails with DataError and nothing else.
 */
export interface CustomerApi {
  /** Null until it is known. */
  session(): Session | null;
  /** Asks again, after `unavailable`. */
  reloadSession(): Promise<void>;
  /** Called after any change; returns the unsubscribe function. */
  subscribe(listener: () => void): () => void;
  /** Emails a one-time code. */
  requestCode(email: string): Promise<void>;
  verifyCode(email: string, code: string): Promise<void>;
  /** `idToken` is what Google's button gives back. */
  signInWithGoogle(idToken: string): Promise<void>;
  /** Finishes registration, which needs the consent wording they agreed to, or changes the details later. */
  saveDetails(d: { name: string; mobile: string; consentVersion?: string }): Promise<void>;
  signOut(): Promise<void>;
  /** Removes the account, its vehicles and its links to garages. Garages keep their own job and invoice records. */
  deleteAccount(): Promise<void>;
  /** The current vehicle first. */
  vehicles(): Promise<Vehicle[]>;
  addVehicle(v: NewVehicle): Promise<Vehicle>;
  /** The vehicle shown on Home and picked first when booking. */
  makeCurrent(id: string): Promise<void>;
  removeVehicle(id: string): Promise<void>;
  /** Garages that take bookings. Matches a city, area, pincode or name; blank means all. */
  searchGarages(query: string, category: Category | null): Promise<Garage[]>;
  garage(id: string): Promise<Garage>;
  /** The garage the customer booked with last, if any. */
  yourGarage(): Promise<Garage | null>;
  /** Tells the garage who they are, without booking. Doing it again changes nothing. */
  registerWithGarage(id: string): Promise<void>;
  appointments(): Promise<Appointment[]>;
  appointment(id: string): Promise<Appointment>;
  /** Sends a request. Only the garage confirms it. */
  requestAppointment(b: BookingRequest): Promise<Appointment>;
  cancelAppointment(id: string, reason: CancelReason): Promise<Appointment>;
}

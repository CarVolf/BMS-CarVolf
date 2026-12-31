import type { Weekday } from "@/lib/time";

/** `mobile` is the ten digits, without +91. */
export type Customer = { mobile: string; name: string };

export const FUELS = ["Petrol", "Diesel", "CNG", "Electric"] as const;
export type Fuel = (typeof FUELS)[number];

/** `registration` is stored without spaces ("RJ14CB7781"); show it with displayRegistration. */
export type NewVehicle = { registration: string; make: string; model: string; fuel: Fuel };
export type Vehicle = NewVehicle & { id: string; year?: number };

export const CATEGORIES = ["Periodic", "AC", "Brakes", "Body work", "Tyres", "Engine"] as const;
export type Category = (typeof CATEGORIES)[number];

/** Null price: the garage gave none. Whether to show one is visiblePrice's decision. */
export type GarageService = { id: string; name: string; minutes: number; pricePaise: number | null };
export type WeeklyHours = { opens: string; closes: string; closedOn: Weekday[] };

/** Empty `services`: the garage has no service list, so the customer describes the problem. */
export type Garage = {
  id: string;
  name: string;
  area: string;
  city: string;
  pincode: string;
  address: string;
  phone: string;
  hours: WeeklyHours;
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
  garage: { id: string; name: string; area: string; address: string; phone: string };
  vehicle: Vehicle;
  services: string[];
  problem?: string;
  requestedFor: string;
  status: AppointmentStatus;
  requestedAt: string;
  confirmedFor?: string;
  confirmedAt?: string;
  closedAt?: string;
  cancelReason?: CancelReason;
  declineReason?: string;
};

export type BookingRequest = { garageId: string; vehicleId: string; serviceIds: string[]; problem?: string; preferredTime: string };

export type Session =
  | { state: "signed_out" }
  /** The code was right, but this is a new customer who has not given a name yet. */
  | { state: "needs_details"; mobile: string }
  | { state: "signed_in"; customer: Customer };

/** `message` is written for the customer and can be shown as it is. */
export class DataError extends Error {
  constructor(message: string, readonly kind: "unavailable" | "rejected" | "not_found" = "rejected") {
    super(message);
  }
}

/**
 * Everything the screens know about data. sample.ts implements it now; a client for /api/customer/v1
 * will implement the same interface. Every call fails with DataError and nothing else.
 */
export interface CustomerApi {
  session(): Session;
  /** Called after any change; returns the unsubscribe function. */
  subscribe(listener: () => void): () => void;
  requestCode(mobile: string): Promise<void>;
  verifyCode(mobile: string, code: string): Promise<void>;
  /** Finishes registration, or changes the name later. */
  saveName(name: string): Promise<void>;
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
  appointments(): Promise<Appointment[]>;
  appointment(id: string): Promise<Appointment>;
  /** Sends a request. Only the garage confirms it. */
  requestAppointment(b: BookingRequest): Promise<Appointment>;
  cancelAppointment(id: string, reason: CancelReason): Promise<Appointment>;
}

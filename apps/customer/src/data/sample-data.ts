import { isOpenOn } from "@/lib/garage";
import { addDays, dayOf } from "@/lib/time";
import { DAYS, type Appointment, type BusinessHours, type Day, type Garage, type Place, type Vehicle } from "./types";

/*
 * Invented people, cars and garages, the same as the Android app's (SampleData.kt). Garage phone numbers
 * are all zeros after the city code, which no real line uses, so Call can't reach anyone.
 */

/** Signs in as a customer who already has a car and appointments. */
export const RETURNING = { email: "ramesh@example.com", mobile: "9829012345", name: "Ramesh Sharma" };
/** Who the sample Google button signs in: new here, with the name Google knows. */
export const GOOGLE = { email: "asha@example.com", mobile: "", name: "Asha Verma" };

export const VEHICLES: Vehicle[] = [{ id: "vehicle-1", registration: "RJ14CB7781", make: "Maruti Suzuki", model: "Swift VXi", fuel: "Petrol", year: 2021 }];

const rupees = (n: number) => n * 100;

/** The same hours every day, closed on one if given. */
const week = (from: string, to: string, closed?: Day) => Object.fromEntries(DAYS.map((d) => [d, { open: d !== closed, from, to }])) as BusinessHours;

type OneBranch = Omit<Garage, "branchId" | "branches" | "holidays">;
const oneBranch = (g: OneBranch): Garage => ({ ...g, holidays: [], branchId: `${g.id}-main`, branches: [{ ...g, id: `${g.id}-main`, name: "Main Branch", serviceIds: g.services.map((s) => s.id) }] });

const ONE_BRANCH: OneBranch[] = [
  {
    id: "shree-auto-care", name: "Shree Auto Care", area: "Malviya Nagar", city: "Jaipur", pincode: "302017", address: "Plot 14, Calgary Road", phone: "+911410000001",
    hours: week("09:30", "19:30", "sun"), categories: ["Periodic", "AC", "Brakes"], offers: "Periodic service, AC, brakes",
    services: [
      { id: "periodic", name: "Periodic service", minutes: 180, pricePaise: rupees(3499), priceIncludesTax: false },
      { id: "ac", name: "AC service", minutes: 120, pricePaise: rupees(1899), priceIncludesTax: false },
      { id: "brake-pads", name: "Brake pads, front", minutes: 60, pricePaise: rupees(2250), priceIncludesTax: false },
    ],
    showPrices: true,
  },
  // Has prices but chose not to show them.
  {
    id: "rajasthan-motors", name: "Rajasthan Motors", area: "Vaishali Nagar", city: "Jaipur", pincode: "302021", address: "Shop 6, Gandhi Path", phone: "+911410000002",
    hours: week("10:00", "20:00", "sun"), categories: ["Body work"], offers: "Body work, painting, denting",
    services: [
      { id: "dent", name: "Dent removal", minutes: 240, pricePaise: rupees(1500), priceIncludesTax: false },
      { id: "panel-paint", name: "Painting, one panel", minutes: 480, pricePaise: rupees(3200), priceIncludesTax: false },
      { id: "polish", name: "Polish and wax", minutes: 150, pricePaise: rupees(1800), priceIncludesTax: false },
    ],
    showPrices: false,
  },
  {
    id: "pink-city-car-clinic", name: "Pink City Car Clinic", area: "Mansarovar", city: "Jaipur", pincode: "302020", address: "41, Madhyam Marg", phone: "+911410000003",
    hours: week("09:30", "18:30", "thu"), categories: ["Periodic", "Tyres"], offers: "Periodic service, tyres, battery",
    services: [
      { id: "periodic", name: "Periodic service", minutes: 180, pricePaise: rupees(2999), priceIncludesTax: false },
      { id: "alignment", name: "Wheel alignment and balancing", minutes: 45, pricePaise: rupees(899), priceIncludesTax: false },
      { id: "battery", name: "Battery replacement", minutes: 30, pricePaise: null, priceIncludesTax: false },
    ],
    showPrices: true,
  },
  // No service list: the customer describes the problem.
  {
    id: "balaji-motor-works", name: "Balaji Motor Works", area: "Sanganer", city: "Jaipur", pincode: "302029", address: "Near Sanganer Stadium, Tonk Road", phone: "+911410000004",
    hours: week("09:00", "19:00", "sun"), categories: ["Engine"], offers: "Engine, clutch, suspension", services: [], showPrices: false,
  },
  {
    id: "marwar-car-care", name: "Marwar Car Care", area: "Sardarpura", city: "Jodhpur", pincode: "342003", address: "9th C Road", phone: "+912910000005",
    hours: week("09:00", "19:00", "sun"), categories: ["Periodic", "AC"], offers: "Periodic service, AC",
    services: [
      { id: "periodic", name: "Periodic service", minutes: 180, pricePaise: rupees(3199), priceIncludesTax: false },
      { id: "ac", name: "AC service", minutes: 90, pricePaise: rupees(1699), priceIncludesTax: false },
    ],
    showPrices: true,
  },
  {
    id: "lake-city-motors", name: "Lake City Motors", area: "Hiran Magri", city: "Udaipur", pincode: "313002", address: "Sector 4, Main Road", phone: "+912940000006",
    hours: week("10:00", "19:30"), categories: ["Periodic", "Brakes", "Tyres"], offers: "Periodic service, brakes, tyres",
    services: [
      { id: "periodic", name: "Periodic service", minutes: 180, pricePaise: rupees(3299), priceIncludesTax: false },
      { id: "brakes", name: "Brake service, all wheels", minutes: 120, pricePaise: rupees(1200), priceIncludesTax: false },
    ],
    showPrices: false,
  },
];

export const GARAGES: Garage[] = ONE_BRANCH.map(oneBranch);
// One garage with a second branch, which offers less and keeps other hours.
{
  const g = GARAGES[4];
  g.branches.push({ id: `${g.id}-ratanada`, name: "Ratanada", area: "Ratanada", city: "Jodhpur", pincode: "342011", address: "Airport Road", phone: "+912910000007", hours: week("10:00", "17:00", "sat"), serviceIds: ["periodic"] });
}

export const garageSnapshot = (g: Garage, at: Place = g): Appointment["garage"] => ({ id: g.id, name: g.name, area: at.area, city: at.city, address: at.address, phone: at.phone });
export const vehicleSnapshot = (v: Vehicle): Appointment["vehicle"] => ({ id: v.id, registration: v.registration, name: `${v.make} ${v.model}` });

/** Placed around `now`, so there is always one ahead and a few behind. */
export function sampleAppointments(now: string): Appointment[] {
  const today = dayOf(now);
  const [first, second, third] = GARAGES;
  const vehicle = vehicleSnapshot(VEHICLES[0]);
  const openDay = (g: Garage, from: number, step: 1 | -1) => {
    let n = from;
    while (!isOpenOn(g, addDays(today, n))) n += step;
    return addDays(today, n);
  };
  const ago = (days: number, time: string) => `${addDays(today, -days)}T${time}`;
  const next = `${openDay(first, 2, 1)}T10:00`;
  const served = openDay(first, -180, -1);
  return [
    { id: "a1", garage: garageSnapshot(first), vehicle, services: ["Periodic service"], requestedFor: next, status: "confirmed", requestedAt: ago(1, "18:12"), confirmedFor: next, confirmedAt: ago(1, "18:40") },
    { id: "a2", garage: garageSnapshot(second), vehicle, services: ["Dent removal"], requestedFor: `${openDay(second, -30, -1)}T12:00`, status: "declined", requestedAt: ago(33, "11:05"), closedAt: ago(33, "16:30"), declineReason: "Fully booked that day" },
    { id: "a3", garage: garageSnapshot(third), vehicle, services: ["Wheel alignment and balancing"], requestedFor: `${openDay(third, -60, -1)}T15:00`, status: "cancelled", requestedAt: ago(70, "09:45"), closedAt: ago(69, "08:20"), cancelledBy: "customer", cancelReason: "Change of plans" },
    { id: "a4", garage: garageSnapshot(first), vehicle, services: ["Periodic service", "AC service"], requestedFor: `${served}T10:00`, status: "checked_in", requestedAt: ago(190, "19:02"), confirmedFor: `${served}T10:00`, confirmedAt: ago(189, "10:15"), closedAt: `${served}T10:08` },
  ];
}

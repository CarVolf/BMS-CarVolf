import { describe, expect, it } from "vitest";
import { formatDuration, formatPrice, initials } from "@/lib/format";
import { bookingTimes, hoursLines, isBookable, openStatus, priceLabel } from "@/lib/garage";
import { addDays, formatWeekdayTime, indiaNow } from "@/lib/time";
import { displayRegistration, emailError, mobileError, normaliseEmail, nameError, normaliseMobile, problemError, registrationError } from "@/lib/validation";
import { GARAGES } from "@/data/sample-data";
import { DAYS, type BusinessHours } from "@/data/types";
import type { Calendar } from "@/lib/garage";

const week = (from: string, to = "19:30") => Object.fromEntries(DAYS.map((d) => [d, { open: d !== "sun", from, to }])) as BusinessHours;
const hours: Calendar = { hours: week("09:30"), holidays: [{ day: "2027-01-05", name: "Garage holiday" }] };

describe("validation", () => {
  it("reads an email however it is typed, and refuses part of one", () => {
    expect(normaliseEmail(" Asha@Example.com ")).toBe("asha@example.com");
    expect(emailError("asha@example.co.in")).toBeNull();
    for (const s of ["", "asha", "asha@example", "asha@example.", "a b@example.com"]) expect(emailError(s)).not.toBeNull();
  });
  it("reads a mobile number however it is typed", () => {
    for (const s of ["9829012345", "+91 98290-12345", "098290 12345", "0091 9829012345"]) expect(normaliseMobile(s)).toBe("9829012345");
  });
  it("refuses numbers that aren't Indian mobiles", () => {
    expect(mobileError("")).toMatch(/Enter your/);
    expect(mobileError("98290")).toMatch(/10-digit/);
    expect(mobileError("1829012345")).toMatch(/start with/);
    expect(mobileError("9829012345")).toBeNull();
  });
  it("reads state, Delhi and Bharat plates", () => {
    expect(displayRegistration("rj-14 cb7781")).toBe("RJ 14 CB 7781");
    expect(displayRegistration("dl1cab1234")).toBe("DL 1C AB 1234");
    expect(displayRegistration("22bh1234aa")).toBe("22 BH 1234 AA");
  });
  it("refuses part of a plate and unknown states", () => {
    for (const s of ["", "RJ14", "XX14CB7781", "RJ14CB0000"]) expect(registrationError(s)).not.toBeNull();
  });
  it("checks names and problems", () => {
    expect(nameError("Ramesh Sharma")).toBeNull();
    expect(nameError("रमेश शर्मा")).toBeNull();
    expect(nameError("R2")).toMatch(/numbers/);
    expect(problemError("noise")).toMatch(/detail/);
    expect(problemError("The clutch slips on a slope")).toBeNull();
  });
});

describe("hours and times", () => {
  it("uses India time across midnight UTC", () => {
    expect(indiaNow(new Date("2026-12-31T20:00:00Z"))).toBe("2027-01-01T01:30");
    expect(addDays("2026-12-31", 2)).toBe("2027-01-02");
    expect(formatWeekdayTime("2027-01-02T10:00")).toBe("Sat 2 Jan, 10:00 am");
  });
  it("says when a garage is open", () => {
    expect(openStatus(hours, "2027-01-02T11:00")).toBe("Open until 7:30 pm");
    expect(openStatus(hours, "2027-01-02T08:00")).toBe("Closed, opens 9:30 am");
    expect(openStatus(hours, "2027-01-02T20:00")).toBe("Closed, opens Mon 9:30 am");
    expect(hoursLines(hours.hours)).toEqual(["Monday to Saturday, 9:30 am to 7:30 pm", "Sunday, closed"]);
  });
  it("offers and accepts only open times in the future", () => {
    const from = (f: string) => ({ ...hours, hours: week(f) });
    expect(bookingTimes(from("11:00"), "2027-01-04")).toEqual(["12:00", "15:00"]);
    expect(bookingTimes(from("16:00"), "2027-01-04")).toEqual(["16:00"]);
    expect(bookingTimes(hours, "2027-01-03")).toEqual([]);
    expect(isBookable(hours, "2027-01-05T10:00", "2027-01-02T11:00")).toBe(false); // holiday
    expect(isBookable(hours, "2027-01-03T10:00", "2027-01-02T11:00")).toBe(false);
    expect(isBookable(hours, "2027-01-02T10:00", "2027-01-02T11:00")).toBe(false);
    expect(isBookable(hours, "2027-01-04T10:00", "2027-01-02T11:00")).toBe(true);
  });
});

it("shows a price only when the garage chose to", () => {
  const [shows, hides] = GARAGES;
  expect(priceLabel(shows, shows.services[0])).toBe("₹3,499 + GST");
  expect(priceLabel(shows, { ...shows.services[0], priceIncludesTax: true })).toBe("₹3,499");
  expect(priceLabel(shows, { ...shows.services[0], pricePaise: 0 })).toBeNull();
  expect(priceLabel(shows, { ...shows.services[0], priceFrom: true })).toBe("From ₹3,499 + GST");
  expect(priceLabel(hides, hides.services[0])).toBeNull();
});

it("formats prices, durations and initials", () => {
  expect(formatPrice(349900)).toBe("₹3,499");
  expect(formatPrice(12345650)).toBe("₹1,23,456.50");
  expect(formatDuration(90)).toBe("About 1.5 hours");
  expect(formatDuration(45)).toBe("About 45 minutes");
  expect(initials("Shree Auto Care")).toBe("SA");
});

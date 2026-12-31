/** The same rules as the Android app (shared/validation/Validation.kt). Each `…Error` says what is wrong, or null. */

export const CODE_LENGTH = 6;
export const RESEND_SECONDS = 30;
export const NAME_MAX = 60;
export const PROBLEM_MAX = 500;

export const EMAIL_MAX = 254;
/** The same address however it was typed: " Asha@Example.com " is "asha@example.com". */
export const normaliseEmail = (input: string) => input.trim().toLowerCase();
export function emailError(input: string): string | null {
  const email = normaliseEmail(input);
  if (!email) return "Enter your email.";
  return email.length <= EMAIL_MAX && /^[^\s@]+@[^\s@.]+(\.[^\s@.]+)+$/.test(email) ? null : "Enter a full email, such as name@example.com.";
}

/** The ten digits from anything typed or pasted: "+91 98290-12345", "098290 12345". */
export function normaliseMobile(input: string): string {
  const d = input.replace(/[^0-9]/g, "");
  if (d.length === 14 && d.startsWith("0091")) return d.slice(4);
  if (d.length === 13 && d.startsWith("091")) return d.slice(3);
  if (d.length === 12 && d.startsWith("91")) return d.slice(2);
  if (d.length === 11 && d.startsWith("0")) return d.slice(1);
  return d;
}

export function mobileError(input: string): string | null {
  const n = normaliseMobile(input);
  if (!n) return "Enter your mobile number.";
  if (n.length !== 10) return "Enter a 10-digit mobile number.";
  if (!/^[6-9]/.test(n)) return "Indian mobile numbers start with 6, 7, 8 or 9.";
  return null;
}

/** "98290 12345". */
export const displayMobile = (n: string) => (n.length > 5 ? `${n.slice(0, 5)} ${n.slice(5)}` : n);

const STATES = new Set(
  "AN AP AR AS BR CG CH DD DL DN GA GJ HP HR JH JK KA KL LA LD MH ML MN MP MZ NL OD OR PB PY RJ SK TG TN TR TS UA UK UP WB".split(" "),
);

/** "rj-14 cb 7781" → "RJ14CB7781". */
export const normaliseRegistration = (input: string) => input.toUpperCase().replace(/[^A-Z0-9]/g, "");

function plateParts(n: string): string[] | null {
  const bharat = /^([0-9]{2})(BH)([0-9]{4})([A-HJ-NP-Z]{1,2})$/.exec(n);
  if (bharat) return bharat.slice(1);
  const m = /^([A-Z]{2})([0-9]{1,2})([A-Z]{0,3})([0-9]{1,4})$/.exec(n);
  if (!m) return null;
  const [, code, rto, series, serial] = m;
  if (!STATES.has(code) || /^0+$/.test(rto) || /^0+$/.test(serial)) return null;
  // Without series letters only the full form is a plate, so a half-typed "RJ14" is not taken for RJ 1 4.
  if (!series && (rto.length < 2 || serial.length < 4)) return null;
  // Delhi puts the vehicle class right after a one-digit office: DL 1C AB 1234.
  const delhi = code === "DL" && rto.length === 1 && series !== "";
  return [code, delhi ? rto + series[0] : rto, delhi ? series.slice(1) : series, serial].filter(Boolean);
}

export function registrationError(input: string): string | null {
  const n = normaliseRegistration(input);
  if (!n) return "Enter the registration number.";
  return plateParts(n) ? null : "Enter it as on the number plate, such as RJ 14 CB 7781.";
}

/** With its spaces when it is a full number, else as typed so far. */
export function displayRegistration(input: string): string {
  const n = normaliseRegistration(input);
  return plateParts(n)?.join(" ") ?? n;
}

export function nameError(input: string): string | null {
  const name = input.trim();
  if (!name) return "Enter your name.";
  if (/\p{Nd}/u.test(name)) return "A name cannot have numbers in it.";
  if (name.length < 2 || !/\p{L}/u.test(name)) return "Enter your full name.";
  if (name.length > NAME_MAX) return `Use ${NAME_MAX} characters or fewer.`;
  return null;
}

export function problemError(input: string): string | null {
  const text = input.trim();
  if (!text) return "Describe the problem.";
  if (text.length < 10) return "Add a little more detail.";
  if (text.length > PROBLEM_MAX) return `Use ${PROBLEM_MAX} characters or fewer.`;
  return null;
}

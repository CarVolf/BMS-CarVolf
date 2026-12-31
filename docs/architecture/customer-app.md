# Customer app: plan and design

Status: 31 Dec 2026. The customer website is built in `apps/customer` with sample data (`pnpm dev:customer`, port 6004). The owner asked for it that day, after first choosing Android; the Android project stays in its own folder. The sign-in approach is tested (section 3). The tables (migration 0059) and the garage's Appointments and Registrations screens are built, on trial and off for every garage. The customer API is built in CarVolf/API-CarVolf (`docs/architecture/customer-api-v1.md` there), off and not released. The website can use it (`NEXT_PUBLIC_CUSTOMER_DATA=live`); by default it still runs on sample data. On 31 Dec 2026 the whole journey was run in a browser across the website, the API and the garage screens on a throwaway database: register, book, accept, confirm, open the job card, cancel, sign out and delete the account. Points marked **Open** still need a decision.

Car owners register themselves, choose a garage, request a service and follow the request. The garage sees the registration and the request on its dashboard, and checks the vehicle in from it.

## 1. Scope of the first version

In: sign-in with a mobile number and one-time code, the customer's own vehicles, finding a garage by city or pincode, registering with it, requesting an appointment, its status, cancelling, and deleting the account.

Later, each as its own release: service history, live job status, estimate approval, reminders, garages near me, pick-up and drop, online payment, iOS.

## 2. Where the work goes

| Part | Repository |
|---|---|
| Schema, migrations, garage screens, business rules | `CarVolf/BMS-CarVolf` |
| Endpoints under `/api/customer/v1` and the customer sign-in | `CarVolf/API-CarVolf` |
| The website: `apps/customer`, the same screens, rules and sample data as the Android app | `CarVolf/BMS-CarVolf` |
| The Android app: Kotlin Multiplatform with Compose, Android first, as the BMS app | Its own folder beside this one, `Customer-CarVolf App`. Its `docs/decisions.md` holds the approved design decisions |

Customer endpoints never share a handler with the staff `/api/v1`. The app uses a single `MainActivity` with `Theme.SplashScreen`; there is no separate splash activity.

## 3. Sign-in

A second Better Auth instance with its own tables: `customer_account`, `customer_session`, `customer_auth_account`, `customer_verification` (`api-platform-database.md` §4.7).

Tested on 31 Dec 2026 with the installed Better Auth 1.7.22, the `phone-number` and signed `bearer` plugins, and an in-memory Postgres:

- A verified code creates a customer account and session in the customer tables only. The same number returns to the same account.
- A customer token is refused by the staff instance and a staff token by the customer instance, even when both share one secret. Production still uses separate secrets.
- A used code is refused. After three wrong codes the right one is refused too. Two simultaneous uses of one code create one account.
- Numbers other than Indian mobiles are refused, email sign-up is closed, and sign-out ends the token.

What the test showed must be handled in the build:

- **Codes are stored in clear text** (`088346:0` in the verification row). Store only a keyed hash: issue our own code in `sendOTP` and check it in the plugin's `verifyOTP`. That path makes single use and the wrong-code limit our job, so the cases above must be tested again.
- **Each new code resets the wrong-code count.** Limit sends and checks per number and per IP in `rate_limit`, with a daily cap per number, which also limits SMS cost.
- **An email is mandatory in Better Auth.** Use a random address at a `.invalid` domain, never the phone number, and never send to it.

`server/notify/sms.ts` has no production provider. Sending codes in India needs a provider and DLT registration of the sender and message template. **Open:** the provider. This blocks launch, not development.

## 4. Data

| Table | Holds |
|---|---|
| `customer_account_vehicle` | The customer's own vehicles, across garages |
| `customer_link` | One customer's registration with one garage: `requested`, `linked`, `declined` or `revoked`. `customer_id` is empty until the garage accepts |
| `appointment` | Garage, branch, link (empty when staff book by phone), customer, vehicle, services or problem, requested and confirmed time, status, `job_id` once checked in |

This changes §4.7: a customer can now ask for the link, but only the garage can grant it.

- **Only the chosen garage sees a registration.** Other garages never see the name or number.
- **A matching number is a hint, not a link.** Staff see "Possible existing customer" and choose to link it or create a new customer. Numbers are reissued and shared in families. Until staff link it, the customer sees none of the garage's earlier records.
- **A vehicle's owner never changes automatically.** A registration number is unique within a garage, so one already held by another customer is shown to staff to resolve.

## 5. Appointment flow

`requested` → `confirmed` → `checked_in`, or `declined`, `cancelled`, `no_show`.

- The garage confirms, proposes another time, or declines with a reason from a dropdown (with Other).
- There are no instant slots: the system doesn't know how many vehicles a branch can take. Requested times are checked against branch hours and holidays.
- An appointment needs a branch, because a job does.
- Check-in uses the existing `checkInVehicle` with source `appointment`, and sets `job_id` in the same transaction, so one appointment can't open two jobs.

## 6. Which garages appear

All of: status `trial` or `active`, Online Bookings switched on by the garage, the `appointments` module available, and the branch active. `publicListing` alone isn't enough: it is on by default, so garages never chose it.

A garage without its own service list shows Services Offered from its profile, and the customer describes the problem.

**Turning it on:** `appointments` is marked `optIn` in `packages/config/src/modules.ts`, so plans that list it don't switch it on; CarVolf turns it on per garage in Garage Features. Before release, check that no production garage already has an `appointments` override switched on (`garage_module_override`): it would see the screen at once. **Open:** whether Free garages get it; proposed answer is to decide after the pilot.

## 7. Screens

**App:** Mobile Number, One-Time Code, Your Details, Add Vehicle, Find a Garage, Garage Details, Request Service, Appointments, Appointment Details, Account.

**Brand colour:** `#FFD600`, for the customer app only; the garage app, console and BMS app keep CarVolf blue. It is the app's primary colour token, never a hex value in a screen.

- Text and icons on yellow are near-black. Black on `#FFD600` has a contrast of 14.9:1; white has 1.4:1 and can't be read.
- Yellow is a fill (primary button, selected item), never text, a link or a thin icon on a light background, where it has the same 1.4:1.
- Warning statuses need a colour, icon and label that can't be mistaken for the brand yellow.

**Garage:** Appointments (Requests, Upcoming, Past), New Appointment for phone bookings, New Registrations, and a notification for each request. The notification is written where the request is made, so it comes with the API (phase 3).

## 8. Phases

| Phase | Work | Done when |
|---|---|---|
| 0 | Sign-in test, this document, screen designs, SMS provider and DLT started | Designs approved |
| 1 | Schema and migration. **Done 31 Dec 2026** | Migration and backup guardrail pass |
| 2 | Garage appointments and registrations. **Done 31 Dec 2026, not released** | Staff can take a phone booking through to check-in |
| 3 | Customer sign-in and endpoints | Isolation tests pass |
| 4 | Website and Android app on the real API. Screens with sample data come first | The whole flow works in a browser and on a phone |
| 5 | Pilot with one garage | Real requests reach check-in |

Release order is garage (its build migrates), console, API, then the app. There is no staging, so the customer API stays behind a switch that is off by default. Rollback is turning the switch off; the tables are additive and stay.

## 9. Checks before release

- **Isolation:** a customer can't read another customer's data, a garage can't see another garage's registrations, and a customer token fails on every staff route.
- **Backups:** every new table is named in `server/backup/tables.ts`. A restore replaces `customer` rows, so test that links and appointments survive it and never point at the wrong customer.
- **Access:** `appointments` rights and the customer principal are added to `docs/security/rbac-permission-matrix.md`.
- **Privacy:** consent is recorded at registration. Account deletion removes sign-in data and links; the garage keeps its own invoices and job records.
- **Abuse:** limits on codes, open requests per customer, and requests per garage per day.
- **Website:** build it with `NEXT_PUBLIC_CUSTOMER_DATA=live`, set `CUSTOMER_API_ORIGIN` and `CUSTOMER_WEB_KEY`, have the consent wording approved (`apps/customer/src/lib/consent.ts`), link the Terms and Privacy Policy at registration, and remove `noindex`.
- **Monitoring:** code send failures, code checks refused, requests waiting too long, and API errors.

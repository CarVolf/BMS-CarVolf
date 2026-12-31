# CarVolf customer website

Car owners register, add a car, choose a garage, request a service and follow the request. By default it runs on sample data in the browser: nothing is sent and no email goes out. It can also use the real customer API. It isn't deployed.

```bash
pnpm dev:customer
```

Run it from the repository root; it opens on http://localhost:6004. Any 6-digit code signs in. `ramesh@example.com` is a customer with a car and bookings; any other email registers a new one. Continue with Google signs in a made-up customer without asking Google. On an appointment, Sample Controls reply as the garage.

## With the real API

Run CarVolf-API locally with `CUSTOMER_API_ENABLED=true` and its own `CUSTOMER_AUTH_SECRET`, on a database that has the garage's migrations. Then set `NEXT_PUBLIC_CUSTOMER_DATA=live` and `CUSTOMER_API_ORIGIN` here (`.env.example` explains each). One-time codes are printed in the API's console. A garage appears only when CarVolf has turned on Appointments for it in Garage Features and it has switched on Online Bookings in Garage Profile.

Checks, from this folder: `pnpm typecheck`, `pnpm lint`, `pnpm test`, `pnpm build`.

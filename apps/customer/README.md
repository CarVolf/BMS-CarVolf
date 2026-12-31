# CarVolf customer website

Car owners register, add a car, choose a garage, request a service and follow the request. It runs entirely on sample data in the browser: nothing is sent, no SMS goes out, and it isn't deployed.

```bash
pnpm dev:customer
```

Run it from the repository root; it opens on http://localhost:6004. Any 6-digit code signs in. `98290 12345` is a customer with a car and bookings; any other Indian mobile number registers a new one. On an appointment, Sample Controls reply as the garage.

Checks, from this folder: `pnpm typecheck`, `pnpm lint`, `pnpm test`, `pnpm build`.

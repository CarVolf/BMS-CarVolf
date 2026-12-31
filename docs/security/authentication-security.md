# Authentication security

Better Auth 1.7 (`apps/garage/src/server/auth/auth.ts`), one instance per deployment, configured by
`packages/authorization/src/session-policy.ts`. History of each control: `rbac-permission-matrix.md` §6.

| Requirement | How it is met | Status |
|---|---|---|
| Password hashing | scrypt N=16384, r=16, p=1, 64-byte key, random salt (`@better-auth/utils/password`). Minimum 8 characters | Met (scrypt rather than Argon2id/bcrypt; F-20) |
| Login and logout | `/api/auth/sign-in/email`, `/sign-out`; both audited | Met |
| Session expiry | Garage: 7 days, refreshed daily. Console: 30 min idle, 12 h maximum | Met |
| Revocation | Session row read on every request; deleting it ends access at once. Revoked on staff/admin disable, garage suspend/archive, password change, MFA reset | Met |
| Cookies | HttpOnly, SameSite=Lax, Secure with `__Secure-` prefix in production, host-only, separate name and signing key per app | Met |
| CSRF | Server Actions: Next.js Origin check. Better Auth: `trustedOrigins` = own origin only | Met |
| Password reset | Admin-assisted: a 256-bit single-use link (SHA-256 stored, 72 h, atomic consume) or a temporary password that only opens Change Password. Self-service: Forgot Password on the login form (see below), on only while email can be sent | Built; off in production until `RESEND_API_KEY` and `EMAIL_FROM` are set (F-19) |
| Single-use reset tokens | `DELETE … RETURNING` in the same transaction as the password change, for invite, admin reset and self-service links | Met |
| Throttling / brute force | Per IP: 5 sign-ins/min. Per account: 10 / 15 min (keyed hash of the email). MFA: 5 wrong codes lock 15 min | Met |
| Credential stuffing | Per-account limit across IPs; audit events `sign_in_failed` / `sign_in_throttled` | Partial: no breached-password check (F-22) |
| Enumeration | Unknown email and wrong password answer the same; access refusal comes only after a correct password, with the same text for every reason | Met |
| Refresh tokens | Not used (server sessions) | n/a |
| Inactive accounts | Sign-in needs an active staff record (garage) or active admin record (console); re-checked on every request | Met |
| Suspension invalidates sessions | Same transaction as the status change (G5) | Met |
| MFA for privileged admins | TOTP + backup codes, mandatory for every console account; cannot be turned off; reset only by another Super Admin | Met for the console. Garage app: optional since 3 Dec (F-21): anyone can turn it on in My Profile; console admins' set-up stays the console's |

## Self-service password reset

`/forgot-password` asks for the sign-in email; the emailed link opens `/reset-password`. Code:
`packages/core/src/features/account/password-reset*.ts`, pages in `apps/garage/src/app`.

- **Switch.** `selfServiceResetAvailable()` is the one gate for the login link, both pages and both
  actions. In production it is on only when `RESEND_API_KEY` and `EMAIL_FROM` both hold a value (blank
  counts as missing); outside production it is always on and emails land in `.emails/`. Read at request
  time, so setting the two variables and redeploying is all it takes. While off, the login form says
  "Forgot password? Ask your Garage Admin to reset access." (console: "a CarVolf Super Admin").
- **Why not Better Auth's reset.** Its `/request-password-reset` and `/reset-password` stay in
  `disabledPaths`. They store the token in plain text and don't end trusted devices or write the audit
  trail. This flow reuses the invite link's design instead (G8).
- **Token.** 256-bit random, only its SHA-256 stored (`verification`, identifier `password-reset:<user>`,
  apart from invite links so a reset never cancels a pending invite). 30 minutes. A new request replaces
  the previous link.
- **Enumeration.** The request answers the same for every address. The account lookup, the link and the
  email run after the answer (`after()`), so timing doesn't tell either. Links go only to people who
  could sign in on that app (the sign-in rule, G3); disabled staff and invited admins get none.
- **Link origin.** Built from the app's configured address (`BETTER_AUTH_URL`), never the request's
  Host header.
- **Limits.** Requests: 5 / 15 min per IP, 3 / hour per address (keyed by a hash, never the address).
  Reset submissions: 10 / 15 min per IP, 5 / 15 min per person.
- **On reset.** One transaction: the link is used up, the password saved, every session in both apps and
  every trusted device ended, `password_changed` (`via: reset_link`) recorded, and an activity entry in
  each garage the person works at. It never activates a console invite. Console accounts still need their
  two-step code at the next sign-in.
- **Audit.** `password_reset_requested`, with `sent` and, when nothing went, the reason (`unknown_email`,
  `no_access`, `email_failed`); an unknown address is stored only as a keyed hash.
- Tests: `apps/garage/tests/unit/password-reset.test.ts`,
  `apps/garage/tests/integration/security-password-reset.test.ts`.

## Console-specific policies

| Policy | Status |
|---|---|
| Public sign-up disabled | `disableSignUp` in production; no sign-up page. Outside production the endpoint stays open for local tooling |
| Super Admins not publicly creatable | Only through `infrastructure/scripts/bootstrap-production-admin.sh` (a person, with the owner DB URL) or by an existing Super Admin inviting |
| Only authorised admins invite console users | Invite, resend, update, disable, MFA reset: Super Admin only |
| MFA mandatory for Super Admins | Yes, for every console account |
| Recent authentication for sensitive operations | Password re-entry for MFA set-up and password change; console sessions expire after 30 idle minutes. Not required per operation (e.g. erase garage asks for the garage code, not the password) | Partial |

## Customers (off, not released)

Car owners sign in with Google or an emailed one-time code, through a separate Better Auth instance and
tables (`customer_account` and others). The rules for codes, limits and Google's tokens are in
`docs/security/authentication-security.md` in CarVolf/API-CarVolf, where that code lives.

On the website (`apps/customer`):

| Requirement | How it is met |
|---|---|
| Token out of reach of scripts | An `HttpOnly`, `SameSite=Lax` cookie, `__Host-` and `Secure` on HTTPS; the browser never receives the token (`src/server/api-proxy.ts`) |
| Requests from other sites | Changes are accepted only when `Origin` is this site |
| What can be reached | A fixed list of calls; every other path answers 404 |
| Google | Its script, frame and styles are allowed by the Content Security Policy only when a client ID is set. The website doesn't trust Google's answer; CarVolf-API checks the token |
| Mobile number | A contact detail nobody checks. It never identifies anyone |

## Open items

- F-19: self-service reset is built and switches on by itself once `RESEND_API_KEY` and `EMAIL_FROM`
  are set on a deployment. Email verification is still off.
- `apps/volfconsole` (not what production serves) has no email sender, so its login form always says
  to ask a CarVolf Super Admin.
- F-21: decided (optional). Revisit making it required for Garage Admins once most have it on.
- F-22: add a breached-password check (k-anonymity; sends a 5-character hash prefix to an external
  service, so it needs the owner's agreement).
- Consider step-up (password or code within the last 5 minutes) for erase garage, plan deletion and
  admin role changes.

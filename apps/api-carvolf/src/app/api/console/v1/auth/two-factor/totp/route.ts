import { codeRoute } from "../code-route";

/** POST /api/console/v1/auth/two-factor/totp: { challenge, code } with the authenticator's 6 digits. */
export const POST = codeRoute("totp");

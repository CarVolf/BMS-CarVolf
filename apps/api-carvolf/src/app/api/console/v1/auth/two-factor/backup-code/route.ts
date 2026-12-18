import { codeRoute } from "../code-route";

/** POST /api/console/v1/auth/two-factor/backup-code: { challenge, code }. The backup code is used up. */
export const POST = codeRoute("backup_code");

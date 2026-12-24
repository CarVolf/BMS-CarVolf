#!/bin/sh
# Switches email on in production, and touches nothing else: sets RESEND_API_KEY and EMAIL_FROM on
# garage-carvolf, volfconsole-carvolf and api-carvolf (team xcarvolf). All three send email: the garage
# its estimates, invoices and invites, the console its owner emails, the API what the mobile apps do.
# Run it yourself, from a trusted machine:
#
#   sh infrastructure/scripts/set-email-secrets.sh
#
# Before saving anything it sends you one test email with the key and sender you give, so a wrong key
# or an unverified domain stops here and not in production. The key is never shown or logged; saving
# passes it to the vercel command, as the other secrets scripts do. Make it in Resend → API Keys, with
# Sending access.
# The live apps pick the values up only when they are deployed again; it offers to rebuild the versions
# that are live now (same code, new settings), garage first, then console, then API.
set -eu
TEAM="${VERCEL_TEAM:-xcarvolf}"
PROJECTS="garage-carvolf volfconsole-carvolf api-carvolf"
for c in vercel curl; do command -v "$c" >/dev/null || { echo "$c not found"; exit 1; }; done
trap 'stty echo 2>/dev/null || true' EXIT INT TERM

printf 'Resend API key (input hidden): '
stty -echo 2>/dev/null || true; read -r key; stty echo 2>/dev/null || true; echo
key=$(printf '%s' "$key" | tr -d '[:space:]')
case "$key" in re_?*) ;; "") echo "No key given. Nothing was changed."; exit 1 ;; *) echo "A Resend key starts with re_. Nothing was changed."; exit 1 ;; esac
case "$key" in *[!A-Za-z0-9_]*) echo "That key has characters a Resend key doesn't. Nothing was changed."; exit 1 ;; esac

printf 'Sender [CarVolf <no-reply@carvolf.com>]: '
read -r from
[ -n "$from" ] || from='CarVolf <no-reply@carvolf.com>'
printf 'Your email address, for the test: '
read -r to
for v in "$from" "$to"; do
  case "$v" in *\"*|*\\*) echo "Leave out quotes and backslashes. Nothing was changed."; exit 1 ;; *?@?*.?*) ;; *) echo "\"$v\" isn't an email address. Nothing was changed."; exit 1 ;; esac
done

# The key goes to curl on its standard input, so it never shows in the process list.
answer=$(printf 'header = "Authorization: Bearer %s"\n' "$key" | curl -sS -m 20 -K - -w '\n%{http_code}' \
  -H 'Content-Type: application/json' https://api.resend.com/emails \
  --data "{\"from\":\"$from\",\"to\":[\"$to\"],\"subject\":\"CarVolf email test\",\"text\":\"Email from CarVolf works. Sent by set-email-secrets.sh before saving the settings.\"}") \
  || { echo "Couldn't reach Resend. Nothing was changed."; exit 1; }
status=$(printf '%s\n' "$answer" | tail -n 1)
if [ "$status" != 200 ]; then
  echo "Resend refused the test ($status). Nothing was changed. It said:"
  printf '%s\n' "$answer" | sed '$d' | sed -E 's/.*"message":"([^"]*)".*/  \1/'
  exit 1
fi
printf 'Resend accepted a test email to %s. Did it arrive (check Spam too)? Type "yes" to save: ' "$to"
read -r ok
[ "$ok" = yes ] || { echo "Nothing was changed."; exit 1; }

put() { # project key value flag
  vercel env add "$2" --environment production --project "$1" --scope "$TEAM" \
    --value "$3" "$4" --force --yes >/dev/null 2>&1 \
    && echo "  set $2 on $1" || { echo "  FAILED to set $2 on $1. Run this again."; exit 1; }
}
for p in $PROJECTS; do
  put "$p" RESEND_API_KEY "$key" --sensitive
  # Not a secret, and readable later, so a blank one is easy to spot. The old one was saved as a secret,
  # which can't be changed to readable, so it goes first (missing is fine).
  vercel env remove EMAIL_FROM --environment production --project "$p" --scope "$TEAM" --confirm-name EMAIL_FROM >/dev/null 2>&1 || true
  put "$p" EMAIL_FROM "$from" --no-sensitive
done
unset key

echo
echo "Saved. The live apps use them after a rebuild of what is live now (no new code goes out)."
printf 'Type "rebuild" to do it now, or press Enter to leave it: '
read -r go
[ "$go" = rebuild ] || { echo "Not rebuilt. Tell Claude the email settings are saved."; exit 0; }
for host in garage.carvolf.com volfconsole.carvolf.com api.carvolf.com; do
  echo "Rebuilding $host (a few minutes)"
  vercel redeploy "$host" --environment production --scope "$TEAM" >/dev/null || { echo "FAILED on $host. The version that was live stays live."; exit 1; }
done
echo "Done. Tell Claude the email settings are live."

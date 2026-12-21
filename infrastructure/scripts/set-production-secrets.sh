#!/bin/sh
# Sets the secrets on the Vercel projects garage-carvolf and volfconsole-carvolf (team xcarvolf),
# for production (branch main) and staging (Preview, branch staging), and the production
# DATABASE_URL on api-carvolf too (garage and console forward /api/* to it).
# Run it yourself, once, from a trusted machine: nothing here is printed, logged or committed.
#
#   sh infrastructure/scripts/set-production-secrets.sh
#
# Asks for the two database URLs (Connect → pooled connection string: Neon project db-carvolf
# (quiet-cherry-82250960, Singapore), branch main, for production; there is no staging database since
# 15 Dec 2026, so press Enter to skip staging), then the Resend API key and sender
# address. Leave the Resend key empty to keep email switched off. Generates fresh
# BETTER_AUTH_SECRET (one per app and environment), LINK_SIGNING_SECRET (shared by the two apps,
# one per environment) and CRON_SECRET (garage). Production and staging never share a value.
# BLOB_READ_WRITE_TOKEN comes from connecting a Vercel Blob store and is not touched. Backup secrets
# (BACKUP_ENCRYPTION_KEY, Google OAuth) are set once with set-backup-secrets.sh, never here.
# Every run replaces the auth and link secrets, which signs everyone out. To change only a database URL,
# use `vercel env add` with `--value` for that variable on all three projects (piping the value in can
# hang at the prompt), then redeploy garage, console and api in that order.
set -eu
TEAM="${VERCEL_TEAM:-xcarvolf}"
command -v vercel >/dev/null || { echo "vercel CLI not found"; exit 1; }
put() { # project key value environment [branch]
  vercel env add "$2" --environment "$4" ${5:+--git-branch "$5"} --project "$1" --scope "$TEAM" \
    --value "$3" --sensitive --force --yes >/dev/null 2>&1 \
    && echo "  set $2 on $1 ($4${5:+ $5})" || { echo "  FAILED to set $2 on $1 ($4${5:+ $5})"; exit 1; }
}
both() { put garage-carvolf "$1" "$2" "$3" ${4:+"$4"}; put volfconsole-carvolf "$1" "$2" "$3" ${4:+"$4"}; }
rand() { openssl rand -base64 32 | tr -d '\n'; }
hidden() { printf '%s' "$1" >&2; stty -echo; read -r v; stty echo; echo >&2; printf '%s' "$v"; }
# Neon's Connect dialog may copy `psql 'postgresql://…'`: keep only the URL.
dburl() { printf '%s' "$1" | sed -E "s/^[[:space:]]*(psql[[:space:]]+)?['\"]?//; s/['\"]?[[:space:]]*$//"; }

prod_db=$(dburl "$(hidden 'Production DATABASE_URL, Neon db-carvolf (quiet-cherry-82250960) branch main (input hidden): ')")
case "$prod_db" in postgres*://*) ;; *) echo "The production URL doesn't start with postgresql://; nothing was set."; exit 1;; esac
stag_db=$(dburl "$(hidden 'Staging DATABASE_URL, Neon branch staging (input hidden; Enter to skip staging): ')")
case "$stag_db" in ""|postgres*://*) ;; *) echo "The staging URL doesn't start with postgresql://; nothing was set."; exit 1;; esac
[ "$prod_db" != "$stag_db" ] || { echo "Production and staging must be different databases; nothing was set."; exit 1; }

echo "Production"
both DATABASE_URL "$prod_db" production
put api-carvolf DATABASE_URL "$prod_db" production
put garage-carvolf BETTER_AUTH_SECRET "$(rand)" production
put volfconsole-carvolf BETTER_AUTH_SECRET "$(rand)" production
both LINK_SIGNING_SECRET "$(rand)" production
put garage-carvolf CRON_SECRET "$(rand)" production
if [ -n "$stag_db" ]; then
  echo "Staging"
  both DATABASE_URL "$stag_db" preview staging
  put garage-carvolf BETTER_AUTH_SECRET "$(rand)" preview staging
  put volfconsole-carvolf BETTER_AUTH_SECRET "$(rand)" preview staging
  both LINK_SIGNING_SECRET "$(rand)" preview staging
  put garage-carvolf CRON_SECRET "$(rand)" preview staging
fi
unset prod_db stag_db

resend=$(hidden 'Resend API key (input hidden; Enter to skip and keep email off): ')
if [ -n "$resend" ]; then
  printf 'Sender address, e.g. CarVolf <no-reply@carvolf.com>: '
  read -r from
  both RESEND_API_KEY "$resend" production
  both EMAIL_FROM "$from" production
fi
unset resend
echo "Done. Tell Claude the secrets are set."

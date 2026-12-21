#!/bin/sh
# Switches garage backups on in production: sets BACKUP_ENCRYPTION_KEY and, optionally, the Google
# OAuth client for Google Drive, on the Vercel projects garage-carvolf and api-carvolf (team xcarvolf).
# Both projects need the same key: the garage app runs Back Up Now and restore, the API runs the
# daily cron, the Drive callback and downloads.
# Run it yourself, from a trusted machine:
#
#   sh infrastructure/scripts/set-backup-secrets.sh
#
# The backup key is made once and never replaced by this script. If it is lost, every backup ever
# made becomes unreadable, so the script copies it to the clipboard (never to the screen) for the
# team's password manager, then clears the clipboard. If either
# project already has a key, it is left alone and only the Google values are asked for.
# Rotating the key is a separate, manual step (docs/architecture/garage-backup-and-caching.md →
# Encryption and tokens): the old key moves to BACKUP_ENCRYPTION_KEY_PREVIOUS.
#
# Google Drive needs an OAuth client (Google Cloud → APIs & Services → Credentials, type Web
# application) with the redirect URI https://<garage domain>/api/backup/google/callback, the
# drive.file scope, and the consent screen published "In production": in Testing mode Google expires
# refresh tokens after 7 days and scheduled backups stop reaching Drive.
set -eu
TEAM="${VERCEL_TEAM:-xcarvolf}"
PROJECTS="garage-carvolf api-carvolf"
command -v vercel >/dev/null || { echo "vercel CLI not found"; exit 1; }
command -v openssl >/dev/null || { echo "openssl not found"; exit 1; }
command -v pbcopy >/dev/null || { echo "pbcopy not found: run this on a Mac"; exit 1; }
put() { # project key value
  vercel env add "$2" --environment production --project "$1" --scope "$TEAM" \
    --value "$3" --sensitive --force --yes >/dev/null 2>&1 \
    && echo "  set $2 on $1" || { echo "  FAILED to set $2 on $1"; exit 1; }
}
has() { # project key
  vercel env ls --environment production --project "$1" --scope "$TEAM" 2>/dev/null | awk '{print $1}' | grep -qx "$2"
}
hidden() { printf '%s' "$1" >&2; stty -echo; read -r v; stty echo; echo >&2; printf '%s' "$v"; }

with_key=""; without_key=""
for p in $PROJECTS; do
  if has "$p" BACKUP_ENCRYPTION_KEY; then with_key="$with_key $p"; else without_key="$without_key $p"; fi
done

if [ -z "$with_key" ]; then
  key=$(openssl rand -base64 32 | tr -d '\n')
  printf '%s' "$key" | pbcopy
  echo
  echo "A new backup key is on the clipboard (it is not shown). Paste it into the team's password"
  echo "manager now, as \"CarVolf BACKUP_ENCRYPTION_KEY (production)\". Without it no backup can be restored."
  echo
  printf 'Type "saved" once it is in the password manager: '
  read -r ok
  printf '' | pbcopy # clear the clipboard either way
  [ "$ok" = "saved" ] || { echo "Nothing was set. The next run makes a different key: delete the one you saved."; exit 1; }
  echo "Backup key"
  for p in $PROJECTS; do put "$p" BACKUP_ENCRYPTION_KEY "$key"; done
  unset key
elif [ -n "$without_key" ]; then
  echo "BACKUP_ENCRYPTION_KEY is set on$with_key but not on$without_key."
  echo "Copy the same value from the password manager onto$without_key:"
  echo "  vercel env add BACKUP_ENCRYPTION_KEY --environment production --project <project> --scope $TEAM --sensitive"
  echo "A new key there would make backups from one app unreadable in the other. Nothing was set."
  exit 1
else
  echo "BACKUP_ENCRYPTION_KEY is already set on both projects; left as it is."
fi

printf 'Google OAuth client ID (Enter to skip Google Drive): '
read -r gid
if [ -n "$gid" ]; then
  gsecret=$(hidden 'Google OAuth client secret (input hidden): ')
  [ -n "$gsecret" ] || { echo "No client secret given; Google Drive was not set."; exit 1; }
  echo "Google Drive"
  for p in $PROJECTS; do put "$p" GOOGLE_OAUTH_CLIENT_ID "$gid"; put "$p" GOOGLE_OAUTH_CLIENT_SECRET "$gsecret"; done
  unset gsecret
fi

echo "Done. Redeploy garage-carvolf, then api-carvolf, so they pick the values up. Tell Claude the backup secrets are set."

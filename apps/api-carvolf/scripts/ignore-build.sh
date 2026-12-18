#!/bin/sh
# Vercel "Ignored Build Step" for apps/api-carvolf (vercel.json → ignoreCommand), the same rule as
# apps/garage/scripts/vercel-ignore-build.sh. Exit 1 builds, exit 0 skips.
# Only production builds: the main branch (VERCEL_ENV=production and VERCEL_GIT_COMMIT_REF=main), on
# both projects. Vercel can make another branch's push a production build (it did on 4 Dec 2026, for
# a new project's first deployment); that build is skipped, and so is a CLI deploy with no branch.
# Every preview is skipped, the staging branch included: staging is no longer deployed (since
# 8 Dec 2026), whatever CARVOLF_DEPLOY says. Test on your machine (`pnpm dev`) and in CI instead.
# A build then happens only when apps/api-carvolf, a shared package or the workspace files changed
# (infrastructure/scripts/app-changed.sh), or when the same commit is redeployed on purpose.
echo "ignore-build: VERCEL_ENV=${VERCEL_ENV:-unset} VERCEL_GIT_COMMIT_REF=${VERCEL_GIT_COMMIT_REF:-unset} CARVOLF_DEPLOY=${CARVOLF_DEPLOY:-unset}"
if [ "${VERCEL_ENV:-}" = "production" ] && [ "${VERCEL_GIT_COMMIT_REF:-}" = "main" ]; then
  kind=production
elif [ "${VERCEL_ENV:-}" = "production" ]; then
  echo "ignore-build: production build of branch ${VERCEL_GIT_COMMIT_REF:-unset}, not main; skipping"
  exit 0
else
  echo "ignore-build: not a production build of main, skipping (staging is no longer deployed)"
  exit 0
fi
# A redeploy of the commit already deployed (Vercel's Redeploy, `vercel redeploy`) is someone
# asking for a rebuild, usually to pick up a changed environment variable: always build it.
if [ -n "${VERCEL_GIT_COMMIT_SHA:-}" ] && [ "${VERCEL_GIT_COMMIT_SHA}" = "${VERCEL_GIT_PREVIOUS_SHA:-}" ]; then
  echo "ignore-build: $kind, redeploy of the same commit, building"
  exit 1
fi
root=$(git rev-parse --show-toplevel)
if sh "$root/infrastructure/scripts/app-changed.sh" apps/api-carvolf "${VERCEL_GIT_PREVIOUS_SHA:-}"; then
  echo "ignore-build: $kind, building"
  exit 1
fi
echo "ignore-build: $kind, but nothing this app uses changed; skipping"
exit 0

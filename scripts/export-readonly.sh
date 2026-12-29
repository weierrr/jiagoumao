#!/usr/bin/env bash
# Offline only. Create a fresh rollback tree from a committed, reviewed revision.
set -euo pipefail
umask 077
cd "$(dirname "$0")/.."
sha=$(git rev-parse --verify 'HEAD^{commit}')
target=$(mktemp -d "${TMPDIR:-/tmp}/jiagoumao-readonly.XXXXXXXX")
git archive "$sha" -- .gitignore index.html src public package.json package-lock.json \
  vite.config.js server.mjs vercel.json scripts/prepare-journey.mjs \
  lib/product-sampling.mjs lib/store-profile.mjs api/analyze.mjs | tar -x -C "$target"
git show "$sha:scripts/readonly-journey.mjs" > "$target/api/journey.mjs"
test ! -e "$target/worker.mjs"
test ! -e "$target/lib/journey.mjs"
node --check "$target/api/journey.mjs"
printf 'Read-only source from %s (no deployment)\n' "$sha" >&2
printf '%s\n' "$target"

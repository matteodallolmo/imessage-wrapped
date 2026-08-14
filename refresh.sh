#!/usr/bin/env bash
# Re-read chat.db, rebuild the site, and redeploy it to the same URL.
#
#   ./refresh.sh            # config.json's defaultSite
#   ./refresh.sh <site>     # one named site
#   ./refresh.sh all        # every site in config.json, in turn
#
# Needs a terminal with Full Disk Access — chat.db and ~/Library/Messages/
# Attachments are both TCC-protected.
set -euo pipefail
cd "$(dirname "$0")"

# config.json is the single source for site config — project ids, URLs, and the
# Open Graph block that vite.config.ts injects. Add a site there, not here.
# It is gitignored — copy config.example.json.
field() { ./.venv/bin/python -c "import json,sys;print(json.load(open('config.json'))$1)"; }
site_names() { ./.venv/bin/python -c "import json;print('\n'.join(json.load(open('config.json'))['sites']))"; }

ORG_ID="$(field "['orgId']")"

deploy_site() {
  site="$1"
  # One Vercel project per site. `web/.vercel/project.json` can only point at one
  # of them, so the id is passed by environment instead of by linking — nothing
  # on disk has to be swapped between deploys.
  project_id="$(field "['sites']['$site']['projectId']" 2>/dev/null || true)"
  url="$(field "['sites']['$site']['url']" 2>/dev/null || true)"
  if [ -z "$project_id" ]; then
    echo "unknown site '$site' — known: $(site_names | tr '\n' ' ')and all" >&2
    exit 2
  fi

  echo "==> [$site] exporting from chat.db"
  ./.venv/bin/python export.py "$site"

  # og.png is per-site and public/ is shared, so it has to be rewritten before
  # each build rather than generated once.
  echo "==> [$site] rendering link-preview image"
  (cd web && node make-og.mjs "$site")

  echo "==> [$site] building site"
  (cd web && SITE="$site" npm run build)

  # Deploy from web/, NOT `vercel deploy dist` — passing a path makes Vercel
  # treat that directory as its own project root and create a second project
  # named "dist". vercel.json skips install/build and serves the prebuilt dist/.
  echo "==> [$site] deploying to $url"
  (cd web && VERCEL_ORG_ID="$ORG_ID" VERCEL_PROJECT_ID="$project_id" \
     npx vercel deploy --prod --yes)

  echo
  echo "==> [$site] live at $url"
}

target="${1:-$(field "['defaultSite']")}"
if [ "$target" = "all" ]; then
  for s in $(site_names); do deploy_site "$s"; echo; done
else
  deploy_site "$target"
fi

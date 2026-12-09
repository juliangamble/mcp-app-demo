#!/bin/zsh
# Replaces MCP_SECRET in .env with a new random value, updates the Keychain copy, and copies
# the new connector URL to the clipboard. Never prints the secret.
#
# Afterwards (TASKS 11.4):
#   1. Restart scripts/demo.sh.
#   2. In Claude: remove the old connector, add it again with the copied URL (No sign-in).
#   3. The new connector URL gives the panel a new origin: the first panel logs a 403 on
#      /api/health with that origin; put it in ALLOWED_ORIGINS in .env and restart demo.sh.
set -eu
cd "${0:A:h:h}"
[[ -f .env ]] || { print -u2 "No .env file"; exit 1; }
grep -q '^MCP_SECRET=' .env || { print -u2 "No MCP_SECRET line in .env"; exit 1; }

new_secret=$(openssl rand -hex 24)
tmp=$(mktemp "${TMPDIR:-/tmp}/env.XXXXXX")
trap 'rm -f "$tmp"' EXIT
awk -v s="$new_secret" '/^MCP_SECRET=/{print "MCP_SECRET=" s; next} {print}' .env >"$tmp"
chmod 600 "$tmp"
mv "$tmp" .env
print "MCP_SECRET replaced in .env (${#new_secret} characters)."

scripts/store-secrets.sh
scripts/copy-connector-url.sh

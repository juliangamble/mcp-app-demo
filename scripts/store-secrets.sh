#!/bin/zsh
# Copies the secrets from .env into the macOS login Keychain (service "cdfg-demo"),
# one item per variable. Re-run after rotating secrets: existing items are updated.
# Prints only each stored value's length, never the value.
# Read one back with: security find-generic-password -s cdfg-demo -a MCP_SECRET -w
set -eu
cd "$(dirname "$0")/.."
[[ -f .env ]] || { echo "No .env file in $(pwd)" >&2; exit 1; }

for key in MCP_SECRET ADMIN_PASSWORD ENCRYPTION_KEY; do
  value=$(grep "^${key}=" .env | cut -d= -f2-)
  if [[ -z "$value" ]]; then
    echo "$key: missing or empty in .env, skipped" >&2
    continue
  fi
  security add-generic-password -U -s cdfg-demo -a "$key" -l "cdfg-demo $key" -w "$value"
  stored=$(security find-generic-password -s cdfg-demo -a "$key" -w)
  if [[ "$stored" == "$value" ]]; then
    echo "$key: stored (${#stored} chars)"
  else
    echo "$key: MISMATCH after storing" >&2
    exit 1
  fi
done

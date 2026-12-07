#!/bin/zsh
# Copies the complete Claude connector URL (<PUBLIC_URL>/mcp/<MCP_SECRET>) to the clipboard,
# with no trailing newline or space, ready to paste into Claude's "Add custom connector" URL field.
# Prints only a masked version: the secret itself is never shown.
set -eu
cd "${0:A:h:h}"
[[ -f .env ]] || { print -u2 "No .env file"; exit 1; }

public_url=$(grep '^PUBLIC_URL=' .env | cut -d= -f2- | tr -d '[:space:]')
secret=$(grep '^MCP_SECRET=' .env | cut -d= -f2- | tr -d '[:space:]')
[[ -n "$public_url" && -n "$secret" ]] || { print -u2 "PUBLIC_URL or MCP_SECRET is empty in .env"; exit 1; }

url="${public_url%/}/mcp/${secret}"
printf '%s' "$url" | pbcopy

copied=$(pbpaste)
[[ "$copied" == "$url" ]] || { print -u2 "Clipboard check failed"; exit 1; }
print "Copied: ${public_url%/}/mcp/<${#secret}-character secret> (${#url} characters, no trailing space)"
print "Paste it into the connector's URL field as the whole URL; type nothing before or after it."

#!/bin/zsh
# Starts the demo: builds, runs the server with .env, and runs the named Cloudflare tunnel
# (cdfg-demo → localhost:3000). Ctrl-C stops both. If either one exits, the other is stopped.
#
# Server request logs go to this terminal; tunnel logs go to logs/tunnel.log.
# The connector URL is <PUBLIC_URL>/mcp/<MCP_SECRET>; this script never prints the secret.
set -eu

ROOT="${0:A:h:h}"
cd "$ROOT"

TUNNEL_NAME=cdfg-demo
TUNNEL_CONFIG="$HOME/.cloudflared/cdfg-demo.yml"
TUNNEL_PORT=3000 # the port the tunnel config forwards to

die() { print -u2 "demo.sh: $*"; exit 1; }

# ---- Preflight
[[ -f .env ]] || die "no .env (copy .env.example and fill it in; see README)"
[[ -f "$TUNNEL_CONFIG" ]] || die "no tunnel config at $TUNNEL_CONFIG"
command -v cloudflared >/dev/null || die "cloudflared not installed (brew install cloudflared)"

export NVM_DIR="$HOME/.nvm"
if [[ -s "$NVM_DIR/nvm.sh" ]]; then
  source "$NVM_DIR/nvm.sh" >/dev/null
  nvm use >/dev/null || die "nvm use failed (nvm install, then retry)"
fi
command -v pnpm >/dev/null || die "pnpm not installed"

# Non-secret values only.
PUBLIC_URL=$(grep '^PUBLIC_URL=' .env | cut -d= -f2-)
PORT=$(grep '^PORT=' .env | cut -d= -f2- || true)
PORT=${PORT:-3000}
[[ -n "$PUBLIC_URL" ]] || die "PUBLIC_URL is empty in .env"
[[ "$PORT" == "$TUNNEL_PORT" ]] || die "PORT in .env is $PORT, but the tunnel forwards to $TUNNEL_PORT"
if lsof -iTCP:"$PORT" -sTCP:LISTEN >/dev/null 2>&1; then
  die "port $PORT is already in use: lsof -iTCP:$PORT -sTCP:LISTEN"
fi
if pgrep -f "cloudflared.*run $TUNNEL_NAME" >/dev/null; then
  die "tunnel $TUNNEL_NAME is already running (spike/run.sh?): pkill -f 'cloudflared.*$TUNNEL_NAME'"
fi

# ---- Build
print "Building…"
pnpm -s build

# ---- Start both, and stop both on exit
mkdir -p logs
SERVER_PID= TUNNEL_PID=
cleanup() {
  trap - EXIT INT TERM
  print "\nStopping…"
  [[ -n "$SERVER_PID" ]] && kill "$SERVER_PID" 2>/dev/null
  [[ -n "$TUNNEL_PID" ]] && kill "$TUNNEL_PID" 2>/dev/null
  wait 2>/dev/null
  print "Stopped. $PUBLIC_URL now returns 530."
}
trap cleanup EXIT
trap 'exit 130' INT TERM

node --env-file=.env packages/node/dist/main.js &
SERVER_PID=$!

cloudflared tunnel --no-autoupdate --config "$TUNNEL_CONFIG" run "$TUNNEL_NAME" >logs/tunnel.log 2>&1 &
TUNNEL_PID=$!

# ---- Wait until the server answers locally, then publicly through the tunnel.
# Our app returns 404 for "/", so a 404 means it is up; 530 means the tunnel is still connecting.
wait_for() { # url, label, seconds
  local code
  for _ in {1..$3}; do
    kill -0 "$SERVER_PID" 2>/dev/null || die "the server exited (see the errors above)"
    kill -0 "$TUNNEL_PID" 2>/dev/null || die "the tunnel exited (see logs/tunnel.log)"
    code=$(curl -s -o /dev/null -m 5 -w '%{http_code}' "$1" || true)
    [[ "$code" == 404 ]] && { print "✓ $2 is up"; return 0; }
    sleep 1
  done
  die "$2 did not come up (last status: ${code:-none})"
}
wait_for "http://127.0.0.1:$PORT/" "local server" 15
wait_for "$PUBLIC_URL/" "$PUBLIC_URL" 60

cat <<EOF

Demo running. Ctrl-C stops the server and the tunnel.
  Connector URL: run scripts/copy-connector-url.sh in another terminal; it copies the
                 whole URL (no trailing space) for Claude's connector URL field.
  Tunnel log:    logs/tunnel.log

EOF

# ---- Run until either process exits (or Ctrl-C)
while kill -0 "$SERVER_PID" 2>/dev/null && kill -0 "$TUNNEL_PID" 2>/dev/null; do
  sleep 1
done
kill -0 "$SERVER_PID" 2>/dev/null || print -u2 "demo.sh: the server exited"
kill -0 "$TUNNEL_PID" 2>/dev/null || print -u2 "demo.sh: the tunnel exited (see logs/tunnel.log)"
exit 1

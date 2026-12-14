#!/usr/bin/env bash
# One-command playtest: builds the client, starts the server, opens a cloudflared quick tunnel
# and prints the public link. Ctrl-C stops everything.
set -euo pipefail

PORT=2567
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

command -v cloudflared >/dev/null || { echo "Falta cloudflared (brew install cloudflared)" >&2; exit 1; }

if lsof -iTCP:"$PORT" -sTCP:LISTEN >/dev/null 2>&1; then
  echo "El puerto $PORT está ocupado. Cerrá lo que lo use y reintentá:" >&2
  lsof -iTCP:"$PORT" -sTCP:LISTEN >&2 || true
  exit 1
fi

LOG_DIR="$(mktemp -d)"
SERVER_PID=""
TUNNEL_PID=""

cleanup() {
  trap - INT TERM EXIT
  [ -n "$TUNNEL_PID" ] && kill "$TUNNEL_PID" 2>/dev/null || true
  [ -n "$SERVER_PID" ] && kill "$SERVER_PID" 2>/dev/null || true
  # npm/tsx may leave a grandchild holding the port: kill whatever still listens.
  local left
  left="$(lsof -tiTCP:"$PORT" -sTCP:LISTEN 2>/dev/null || true)"
  [ -n "$left" ] && kill $left 2>/dev/null || true
  wait 2>/dev/null || true
  echo "Playtest detenido."
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

echo "Compilando el cliente..."
npm run build -w client >"$LOG_DIR/build.log" 2>&1 || { cat "$LOG_DIR/build.log" >&2; exit 1; }

echo "Iniciando el servidor en el puerto $PORT..."
env -u MG_DEV_TELEPORT -u MG_DEV_LAG_MS NODE_ENV=production PORT="$PORT" npm run start -w server >"$LOG_DIR/server.log" 2>&1 &
SERVER_PID=$!

ready=0
for _ in $(seq 1 80); do
  if curl -fs -o /dev/null "http://localhost:$PORT/"; then ready=1; break; fi
  kill -0 "$SERVER_PID" 2>/dev/null || break
  sleep 0.25
done
if [ "$ready" != 1 ]; then
  echo "El servidor no respondió en 20 s. Log:" >&2
  cat "$LOG_DIR/server.log" >&2
  exit 1
fi

echo "Abriendo el túnel de Cloudflare..."
cloudflared tunnel --url "http://localhost:$PORT" >"$LOG_DIR/tunnel.log" 2>&1 &
TUNNEL_PID=$!

URL=""
REGISTERED=0
for _ in $(seq 1 90); do
  # Only trust the URL once cloudflared reports a live connection; api.trycloudflare.com appears in error logs.
  if grep -q 'Registered tunnel connection' "$LOG_DIR/tunnel.log"; then REGISTERED=1; fi
  URL="$(grep -Eo 'https://[A-Za-z0-9-]+\.trycloudflare\.com' "$LOG_DIR/tunnel.log" | grep -v '^https://api\.' | head -n1 || true)"
  [ "$REGISTERED" = 1 ] && [ -n "$URL" ] && break
  URL=""
  kill -0 "$TUNNEL_PID" 2>/dev/null || break
  sleep 0.5
done
if [ -z "$URL" ]; then
  echo "El túnel no se registró en 45 s. Últimas líneas del log:" >&2
  tail -n 20 "$LOG_DIR/tunnel.log" >&2
  exit 1
fi

MSG="Mandá este link a tus amigos"
W=$(( ${#URL} > ${#MSG} ? ${#URL} : ${#MSG} ))
LINE="$(printf '%*s' $((W + 4)) '' | tr ' ' '-')"
echo
echo "+$LINE+"
# pad by character count (printf %-Ns counts bytes, which breaks on the accented message)
pad() { printf '|  %s%*s  |\n' "$1" $(( W - ${#1} )) ''; }
pad "$MSG"
pad "$URL"
echo "+$LINE+"
echo
echo "Ctrl-C para detener todo. Logs: $LOG_DIR"

# Stay alive while both children run; exit (and clean up) if either dies.
while kill -0 "$SERVER_PID" 2>/dev/null && kill -0 "$TUNNEL_PID" 2>/dev/null; do
  sleep 1
done
echo "Un proceso terminó inesperadamente. Logs en $LOG_DIR" >&2
exit 1

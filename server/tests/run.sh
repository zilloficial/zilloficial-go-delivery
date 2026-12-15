#!/usr/bin/env bash
# Testes de banco do backend próprio: aplica server/migrations/*.sql em ordem
# (uma transação por arquivo, como o runner da API) num PostgreSQL 16 temporário
# e roda os cenários de tests/*.sql. Uso: npm run test:db  (dentro de server/)
set -euo pipefail
DIR="$(cd "$(dirname "$0")" && pwd)"
ROOT="$DIR/.."
PGBIN="${PGBIN:-/usr/lib/postgresql/16/bin}"
DATA="$(mktemp -d)"
PORT="${PGPORT_TEST:-55433}"
RUN_AS=""
if [ "$(id -u)" = "0" ]; then chown -R postgres "$DATA"; RUN_AS="runuser -u postgres --"; fi
cleanup() { $RUN_AS "$PGBIN/pg_ctl" -D "$DATA" -m immediate stop >/dev/null 2>&1 || true; rm -rf "$DATA"; }
trap cleanup EXIT

$RUN_AS "$PGBIN/initdb" -D "$DATA" -A trust -U postgres >/dev/null
$RUN_AS "$PGBIN/pg_ctl" -D "$DATA" -o "-p $PORT -k /tmp" -l "$DATA/log" start -w >/dev/null
PSQL="psql -h /tmp -p $PORT -U postgres -v ON_ERROR_STOP=1 -q -o /dev/null"
$PSQL -c "create database go_test" postgres
for f in "$ROOT"/migrations/*.sql; do
  echo "→ migration $(basename "$f")"
  $PSQL -d go_test -1 -f "$f"
done
for t in "$DIR"/*_test.sql; do
  echo "→ $(basename "$t")"
  $PSQL -d go_test -f "$t"
done
echo "✔ Testes de banco do servidor concluídos"

if [ "${GO_ACCESS_TEST:-}" = 1 ]; then
  $PSQL -c "create database access_test" postgres
  DATABASE_URL="postgresql://postgres@127.0.0.1:$PORT/access_test" PORT=3999 HOST=127.0.0.1 \
  JWT_SECRET="$(openssl rand -hex 32)" SUPERADMIN_EMAIL=admin@example.test SUPERADMIN_SETUP_CODE=ci-setup-9f27c1a4b8d3e6f05a2c7b91 \
  node "$ROOT/dist/index.js" > "$DATA/api.log" 2>&1 &
  pid=$!
  trap 'kill "$pid" 2>/dev/null || true; cleanup' EXIT
  for i in {1..30}; do curl -sf http://127.0.0.1:3999/health >/dev/null && break; sleep 1; done
  node "$DIR/access.mjs" || { tail -30 "$DATA/api.log"; exit 1; }
fi

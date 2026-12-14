#!/usr/bin/env bash
# Testes do banco em PostgreSQL + PostGIS local (cluster temporário).
# Uso: npm run test:db   (requer postgresql-16 e postgresql-16-postgis-3 instalados)
set -euo pipefail
DIR="$(cd "$(dirname "$0")" && pwd)"
ROOT="$DIR/.."
PGBIN="${PGBIN:-/usr/lib/postgresql/16/bin}"
DATA="$(mktemp -d)"
PORT="${PGPORT_TEST:-55432}"
RUN_AS=""
if [ "$(id -u)" = "0" ]; then chown -R postgres "$DATA"; RUN_AS="runuser -u postgres --"; fi

cleanup() { $RUN_AS "$PGBIN/pg_ctl" -D "$DATA" -m immediate stop >/dev/null 2>&1 || true; rm -rf "$DATA"; }
trap cleanup EXIT

$RUN_AS "$PGBIN/initdb" -D "$DATA" -A trust -U postgres >/dev/null
$RUN_AS "$PGBIN/pg_ctl" -D "$DATA" -o "-p $PORT -k /tmp -c max_connections=50" -l "$DATA/log" start -w >/dev/null

PSQL="psql -h /tmp -p $PORT -U postgres -v ON_ERROR_STOP=1 -q -o /dev/null"
$PSQL -c "create database go_test" postgres
$PSQL -d go_test -f "$DIR/supabase_stubs.sql"
for f in "$ROOT"/migrations/*.sql; do
  echo "→ migration $(basename "$f")"
  $PSQL -d go_test -f "$f"
done
echo "→ testes de fluxo"
$PSQL -d go_test -f "$DIR/flow_test.sql"
echo "→ teste de aceite simultâneo"
bash "$DIR/concurrency_test.sh" "$PORT"
echo "✔ Todos os testes de banco passaram"

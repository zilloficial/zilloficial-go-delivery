#!/usr/bin/env bash
# Backup do GO Delivery: banco PostgreSQL + uploads.
# Uso: DATABASE_URL=postgres://... UPLOAD_DIR=/caminho/uploads \
#      BACKUP_DIR=/caminho/backups bash scripts/backup-go.sh
# Agende no cron da hospedagem (ex.: diário) e guarde cópia FORA do
# servidor. Teste o restore num banco descartável antes de precisar.
set -euo pipefail
: "${DATABASE_URL:?defina DATABASE_URL}"
BACKUP_DIR="${BACKUP_DIR:-./backups}"
UPLOAD_DIR="${UPLOAD_DIR:-server/uploads}"
STAMP="$(date +%Y%m%d-%H%M%S)"
mkdir -p "$BACKUP_DIR"
pg_dump "$DATABASE_URL" --format=custom --no-owner \
  --file "$BACKUP_DIR/go-db-$STAMP.dump"
if [ -d "$UPLOAD_DIR" ]; then
  tar -czf "$BACKUP_DIR/go-uploads-$STAMP.tar.gz" -C "$(dirname "$UPLOAD_DIR")" "$(basename "$UPLOAD_DIR")"
fi
# Retenção local: 14 dias (a cópia externa é responsabilidade do dono).
find "$BACKUP_DIR" -name 'go-*' -mtime +14 -delete
echo "backup ok: $BACKUP_DIR/go-db-$STAMP.dump"
# Restore (banco vazio): pg_restore --no-owner -d "$DATABASE_URL" arquivo.dump

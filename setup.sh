#!/usr/bin/env bash
# Installs all dependencies for backend and frontend. Usage: ./setup.sh
set -euo pipefail
root="$(cd "$(dirname "$0")" && pwd)"

major="$(node --version | sed 's/^v//' | cut -d. -f1)"
if [ "$major" -lt 20 ]; then echo "Node.js 20 or newer is required (found $(node --version))." >&2; exit 1; fi

for dir in backend frontend; do
  echo; echo "==> npm ci in $dir"
  (cd "$root/$dir" && npm ci)
done

if [ ! -f "$root/backend/.env" ]; then
  cp "$root/backend/.env.example" "$root/backend/.env"
  echo; echo "Created backend/.env from .env.example"
fi

if ! command -v pg_dump >/dev/null 2>&1 && [ -z "${PG_BIN_DIR:-}" ]; then
  echo "WARNING: pg_dump/pg_restore not found. Backups and the backup test need the PostgreSQL 17 client tools (or set PG_BIN_DIR)." >&2
fi

echo; echo "Done. Next: cd backend && npm run dev:db && npm run db:setup && npm run create-admin"
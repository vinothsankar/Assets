# Installs all dependencies for backend and frontend. Usage: .\setup.ps1
$ErrorActionPreference = 'Stop'
$root = $PSScriptRoot

$nodeVersion = (node --version) -replace '^v', ''
if ([int]($nodeVersion.Split('.')[0]) -lt 20) { throw "Node.js 20 or newer is required (found $nodeVersion)." }

foreach ($dir in 'backend', 'frontend') {
  Write-Host "`n==> npm ci in $dir"
  Push-Location (Join-Path $root $dir)
  try {
    npm ci
    if ($LASTEXITCODE -ne 0) { throw "npm ci failed in $dir" }
  } finally { Pop-Location }
}

$envFile = Join-Path $root 'backend\.env'
if (-not (Test-Path $envFile)) {
  Copy-Item (Join-Path $root 'backend\.env.example') $envFile
  Write-Host "`nCreated backend\.env from .env.example"
}

if (-not (Get-Command pg_dump -ErrorAction SilentlyContinue) -and -not $env:PG_BIN_DIR) {
  Write-Warning 'pg_dump/pg_restore not found. Backups and the backup test need the PostgreSQL 17 client tools (or set PG_BIN_DIR).'
}

Write-Host "`nDone. Next: cd backend; npm run dev:db; npm run db:setup; npm run create-admin"


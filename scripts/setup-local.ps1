# AutoCompany One-Command Local Setup for Windows (PowerShell)
$ErrorActionPreference = "Stop"

Write-Host "=== AutoCompany Local-First Setup ===" -ForegroundColor Cyan

# 1. Verify Node.js
if (-not (Get-Command node -ErrorAction SilentlyContinue)) {
  Write-Error "Node.js 20+ is required. Install from https://nodejs.org/"
}
Write-Host "Node.js: $(node --version)"

# 2. Auto-generate local secrets into .env.local (never overwrites existing secrets)
node scripts/setup-local.mjs

# 3. Check Docker Desktop availability
if (Get-Command docker -ErrorAction SilentlyContinue) {
  docker info *> $null
  if ($LASTEXITCODE -eq 0) {
    Write-Host "Docker daemon detected. Starting local execution worker..." -ForegroundColor Green
    docker compose up --build -d
    Write-Host "Worker health check: http://127.0.0.1:4100/health" -ForegroundColor Green
  } else {
    Write-Warning "Docker CLI found, but Docker Desktop is not running. Start Docker Desktop, then run: docker compose up --build"
  }
} else {
  Write-Warning "Docker Desktop not installed. Install Docker Desktop (WSL 2 enabled) for full isolated Python/FastAPI/React builds."
}

Write-Host ""
Write-Host "Setup complete. No paid sandbox, Redis, GitHub, or OpenAI keys required." -ForegroundColor Cyan

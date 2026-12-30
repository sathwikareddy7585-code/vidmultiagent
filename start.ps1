# AutoCompany — Start Local Services (Windows PowerShell)
$ErrorActionPreference = "Stop"

Write-Host "=== Starting AutoCompany (Zero-API-Key Mode) ===" -ForegroundColor Cyan

if (-not (Test-Path ".env.local")) {
  Write-Host "[..] First run detected — executing setup.ps1..."
  powershell -ExecutionPolicy Bypass -File "$PSScriptRoot\setup.ps1"
}

if (Get-Command docker -ErrorAction SilentlyContinue) {
  docker info *> $null
  if ($LASTEXITCODE -eq 0) {
    Write-Host "[..] Ensuring execution worker container is running..."
    docker compose up -d
  }
}

Write-Host "[..] Starting AutoCompany server at http://localhost:3000 ..." -ForegroundColor Green
Write-Host "     Open Infrastructure Setup to select your Ollama model and verify health." -ForegroundColor Gray
npm run dev

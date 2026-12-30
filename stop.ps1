# AutoCompany — Stop Local Services (Windows PowerShell)
$ErrorActionPreference = "Stop"

Write-Host "=== Stopping AutoCompany Docker Services ===" -ForegroundColor Cyan

if (Get-Command docker -ErrorAction SilentlyContinue) {
  docker info *> $null
  if ($LASTEXITCODE -eq 0) {
    docker compose down
    Write-Host "[OK] Local execution worker containers stopped." -ForegroundColor Green
  } else {
    Write-Host "[INFO] Docker daemon is not running."
  }
} else {
  Write-Host "[INFO] Docker is not installed."
}

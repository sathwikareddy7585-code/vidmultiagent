# AutoCompany — Zero-API-Key Local Setup (Windows PowerShell)
# Detects prerequisites, checks Ollama & installed models, auto-generates secure internal secrets,
# initializes directories/database config, and prepares the isolated execution worker.
$ErrorActionPreference = "Stop"

Write-Host "=== AutoCompany Zero-API-Key Local Setup ===" -ForegroundColor Cyan

# 1. Node.js check
if (-not (Get-Command node -ErrorAction SilentlyContinue)) {
  Write-Error "Node.js 20+ is required. Install from https://nodejs.org/"
}
Write-Host "[OK] Node.js $(node --version)" -ForegroundColor Green

# 2. Check Ollama installation & running models
if (Get-Command ollama -ErrorAction SilentlyContinue) {
  Write-Host "[OK] Ollama CLI: $(ollama --version)" -ForegroundColor Green
  try {
    $tags = Invoke-RestMethod -Uri "http://127.0.0.1:11434/api/tags" -TimeoutSec 3
    if ($tags.models.Count -gt 0) {
      Write-Host "[OK] Installed Ollama models:" -ForegroundColor Green
      foreach ($m in $tags.models) { Write-Host "     - $($m.name)" }
    } else {
      Write-Warning "Ollama is running, but no models are installed yet."
      Write-Host "     Recommended for 8-12 GB RAM: ollama pull qwen2.5-coder:3b"
      Write-Host "     Recommended for 16 GB+ RAM:  ollama pull qwen2.5-coder:7b"
    }
  } catch {
    Write-Warning "Ollama CLI found, but service at http://127.0.0.1:11434 is not responding. Launch Ollama from Start Menu."
  }
} else {
  Write-Warning "Ollama is not installed. Download from https://ollama.com/download (free, zero API keys)."
}

# 3. Check Docker Desktop availability
$dockerReady = $false
if (Get-Command docker -ErrorAction SilentlyContinue) {
  docker info *> $null
  if ($LASTEXITCODE -eq 0) {
    $dockerReady = $true
    Write-Host "[OK] Docker daemon is running." -ForegroundColor Green
  } else {
    Write-Warning "Docker CLI found, but Docker Desktop is not running. Start Docker Desktop (WSL 2 enabled)."
  }
} else {
  Write-Warning "Docker Desktop not installed. Download from https://www.docker.com/products/docker-desktop/"
}

# 4. Generate internal CSPRNG secrets & initialize workspace/ + data/
Write-Host "[..] Generating secure internal secrets in .env.local (gitignored)..."
node scripts/setup-local.mjs

# 5. Install Node dependencies if node_modules missing
if (-not (Test-Path "node_modules")) {
  Write-Host "[..] Installing npm dependencies..."
  npm install
}

# 6. Build/start isolated Docker execution worker if Docker is ready
if ($dockerReady) {
  Write-Host "[..] Building & starting isolated execution worker..."
  docker compose up --build -d
  try {
    $w = Invoke-RestMethod -Uri "http://127.0.0.1:4100/health" -TimeoutSec 5
    if ($w.ok) {
      Write-Host "[OK] Execution worker healthy at http://127.0.0.1:4100" -ForegroundColor Green
    }
  } catch {
    Write-Warning "Worker container started; health check still warming up at http://127.0.0.1:4100/health"
  }
}

Write-Host ""
Write-Host "Setup complete! No external API keys required." -ForegroundColor Cyan
Write-Host "Next: run .\start.ps1" -ForegroundColor Cyan

# AutoCompany — Local-First Setup Guide (Windows, macOS & Linux)

Run AutoCompany locally with **zero mandatory paid services**: no E2B, no Daytona, no GitHub personal access token, no OpenAI/Anthropic keys, no Redis subscription, and no paid cloud database.

---

## Prerequisites

1. **Node.js 20+** — https://nodejs.org/
2. **Docker Desktop** (recommended for isolated Python/FastAPI/pytest/Node builds and live previews) — https://www.docker.com/products/docker-desktop/
   - **Windows**: Enable **WSL 2 backend** during Docker Desktop installation and start Docker Desktop before running Compose.
3. **Gemini API Key** — Free Tier or paid key from https://aistudio.google.com/apikey (only needed when running outside Google AI Studio).

---

## One-Command Setup (Windows PowerShell)

From the repository root:

```powershell
powershell -ExecutionPolicy Bypass -File scripts/setup-local.ps1
```

Or double-click `scripts/setup-local.bat`.

This automatically:
1. Creates `./workspace` and `./data` folders.
2. Generates cryptographically random local secrets inside `.env.local` (gitignored, never printed or overwritten):
   - `JWT_SECRET`
   - `EXECUTION_WORKER_TOKEN`
   - `INTERNAL_SERVICE_SECRET`
3. Sets local-first defaults (`EXECUTION_PROVIDER=local_docker`, `EXECUTION_WORKER_URL=http://127.0.0.1:4100`, `DATABASE_URL=sqlite:./data/autocompany.db`, `QUEUE_BACKEND=local_db`).
4. Starts the isolated Docker execution worker via `docker compose up --build -d` (if Docker Desktop is running).

---

## Manual Two-Step Setup (Windows / macOS / Linux)

```bash
# 1. Generate local secrets & folders
npm run setup:local

# 2. Add your GEMINI_API_KEY inside .env.local (if running outside AI Studio)

# 3. Start the isolated local execution worker
docker compose up --build
```

Verify the worker is healthy:
```bash
curl http://127.0.0.1:4100/health
```

---

## Starting the AutoCompany Web App

```bash
npm install
npm run dev
```

Open **http://localhost:3000** → **Infrastructure Setup** to verify live status for:
- Gemini AI Provider
- Database Persistence
- Execution Worker / Provider
- Local Docker Isolation
- Workspace Permissions
- Authentication & Local Secrets
- Background Task Queue

---

## Optional Production Upgrades (Not Required Today)

- **PostgreSQL** (when scaling beyond SQLite locally):
  ```bash
  docker compose --profile postgres up --build
  ```
- **Redis** (when scaling background jobs beyond the persistent DB queue):
  ```bash
  docker compose --profile redis up --build
  ```
- **Remote / Self-Hosted Worker**: Deploy `/worker` on any Docker host and set `EXECUTION_PROVIDER=self_hosted_worker`, `EXECUTION_WORKER_URL`, and `EXECUTION_WORKER_TOKEN`.
- **Third-Party Sandbox Provider**: Optional future extension point (`EXECUTION_PROVIDER=external_sandbox`); never required.

---

## Honest Capability Matrix

| Capability | Inside Cloud Preview (No Docker) | Local Machine with Docker Desktop |
| --- | --- | --- |
| Companies, 11+ departments, agents, approvals | Yes (PostgreSQL) | Yes |
| Gemini CEO & multi-agent orchestration | Yes (subject to API quota) | Yes (subject to API quota) |
| Workspace isolation & file version history | Yes | Yes |
| Node.js tests, Git diff/commit, Python stdlib (`py_compile`, `unittest`, `sqlite3`) | Yes (allowlisted sandbox) | Yes |
| Full `pip install`, FastAPI, `pytest`, `uvicorn` live previews | Unavailable (honestly reported) | Yes (isolated Docker worker) |
| Paid third-party sandboxes / Redis / OpenAI / GitHub PAT | Not required | Not required |

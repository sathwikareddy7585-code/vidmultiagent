# AutoCompany — Zero-API-Key Autonomous AI Organization

Run a real, locally executable multi-agent AI company with **no mandatory external API keys, access tokens, or paid sandbox subscriptions**.

- **Primary AI engine**: Local [Ollama](https://ollama.com/download) (`http://localhost:11434`) supporting Qwen coding, Llama, Gemma, and any installed Ollama model — shared through a hardware-aware inference queue across all role-based agents (CEO, CTO, COO, CFO, PM, Architect, Backend, Frontend, DB, AI, QA, Security, DevOps, Technical Writer).
- **Optional managed AI**: If hosted inside Google AI Studio with managed inference injected, `AI_PROVIDER=auto` can use it when local Ollama is absent — zero API key form required.
- **Built-in isolated execution**: Self-hosted Docker worker (`/worker`) bound to `127.0.0.1` with CPU, memory, PID, timeout, and network caps. Never executes arbitrary code on the unrestricted host and never exposes the host Docker socket to generated apps.
- **Zero manual secret setup**: `setup.ps1` / `npm run setup:local` generates `JWT_SECRET`, `EXECUTION_WORKER_TOKEN`, and `INTERNAL_SERVICE_SECRET` automatically into gitignored `.env.local`.

---

## Windows Quick Start (PowerShell)

1. Install **Node.js 20+**, **Ollama** (https://ollama.com/download), and **Docker Desktop** (enable WSL 2).
2. Pull one local coding model suited to your RAM:
   ```powershell
   # 8–12 GB RAM (Low-Memory Mode)
   ollama pull qwen2.5-coder:3b

   # 16 GB+ RAM (Balanced Mode)
   ollama pull qwen2.5-coder:7b
   ```
3. Run the automated setup script from the repository root:
   ```powershell
   powershell -ExecutionPolicy Bypass -File setup.ps1
   ```
4. Start AutoCompany and the isolated execution worker:
   ```powershell
   powershell -ExecutionPolicy Bypass -File start.ps1
   ```
5. Open **http://localhost:3000** → **Infrastructure Setup**, select your installed model, run **Test local AI** and **Test execution**, then open **Product Development → Autonomous Engine**.
6. Stop local containers cleanly anytime:
   ```powershell
   powershell -ExecutionPolicy Bypass -File stop.ps1
   ```

---

## Google AI Studio Cloud Preview vs. Local Execution

A cloud-hosted preview container cannot reach `localhost:11434` (Ollama) or Docker Desktop on your Windows machine directly.

| Feature | Cloud Preview (Google AI Studio) | Local Machine (Windows + Ollama + Docker) |
| --- | --- | --- |
| Companies, departments, agents, approvals, DB | Yes (PostgreSQL) | Yes |
| Local Ollama inference & model discovery | Unavailable (host has no Ollama) | Yes (zero API keys) |
| Hardware-aware execution profiles & queue | Yes (auto-detects CPU/RAM) | Yes |
| Isolated Docker worker & FastAPI/pytest live previews | Unavailable (host has no Docker) | Yes (`docker compose up --build`) |
| Allowlisted stdlib checks (Node/Git/Python `py_compile`/`unittest`) | Yes | Yes |
| Mandatory external API keys / paid sandboxes | None | None |

---

## End-to-End Local Acceptance Test

Once Ollama and Docker Desktop are running locally:
1. Open **Product Development → Autonomous Engine**.
2. Launch:
   > *"Build a functional task management application with a responsive frontend, backend APIs, database persistence and create, read, update and delete functionality."*
3. Verify real files appear under `workspace/project_<id>/`, tests execute in the Docker worker, the preview starts on `http://127.0.0.1:8100+`, and source ZIP export downloads cleanly.

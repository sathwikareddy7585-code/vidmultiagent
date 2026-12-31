# AutoCompany Background Worker

Optional persistent Node.js worker for unattended execution of queued `workflow_steps` stored in Supabase PostgreSQL.

Without this worker running, AutoCompany still executes workflows reliably via the active browser session with PostgreSQL checkpointing, pause, resume, and retry.

## Required Environment Variables

Set these **server-side only** (never expose them in `VITE_*` variables or browser code):

- `VITE_SUPABASE_URL` (or `SUPABASE_URL`) — Your Supabase project URL.
- `SUPABASE_SERVICE_ROLE_KEY` — Service role key (needed strictly to call `public.claim_next_workflow_step`, which is revoked from `anon` and `authenticated`).
- `GEMINI_API_KEY` — Your Gemini API key for real structured inference.

Optional:

- `GEMINI_MODEL` — Override the default Gemini model alias.
- `WORKER_POLL_INTERVAL_MS` — Poll interval in milliseconds (default: `4000`).
- `WORKER_LEASE_SECONDS` — Step lease timeout in seconds (default: `120`, range `30–300`).
- `WORKER_ID` — Custom worker identifier for lease tracking and logs.

## Prerequisites

1. Run `supabase/migrations/0001_initial_schema.sql` and `supabase/migrations/0002_realtime_and_worker.sql` in your Supabase project.
2. Verify `public.claim_next_workflow_step(text, integer)` exists and is executable only by `service_role`.

## Running Locally

```bash
VITE_SUPABASE_URL=https://YOUR_PROJECT.supabase.co \
SUPABASE_SERVICE_ROLE_KEY=your-service-role-key \
GEMINI_API_KEY=your-gemini-api-key \
npx tsx worker/worker.ts
```

Press `Ctrl+C` (`SIGINT` / `SIGTERM`) for graceful shutdown after the current step completes.

## Deploying as a Persistent Service

### Railway / Render / Fly.io
- Start command: `npx tsx worker/worker.ts`
- Attach the environment variables listed above in the platform dashboard.
- You can safely run multiple replicas — `claim_next_workflow_step` uses PostgreSQL `FOR UPDATE SKIP LOCKED` with expiring leases so two workers never double-execute the same step.

### Vercel Cron Alternative (Lease Tick Endpoint)
If you only want to run lightweight cron checks against your Vercel deployment:
1. Set `WORKER_CRON_SECRET` and `SUPABASE_SERVICE_ROLE_KEY` in Vercel Project Settings → Environment Variables.
2. Schedule an external cron (or Vercel Cron) sending:
   ```bash
   POST https://YOUR_DOMAIN/api/worker/tick
   Authorization: Bearer YOUR_WORKER_CRON_SECRET
   ```
Note: `POST /api/worker/tick` validates the secret, claims one pending step, and returns metadata without exposing secrets. For full multi-step unattended Gemini execution, deploy `worker/worker.ts` on a persistent Node runtime.

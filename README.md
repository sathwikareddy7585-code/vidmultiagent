# AutoCompany — Autonomous AI-Powered Organization

AutoCompany is a full-stack multi-agent enterprise platform where specialized AI executives, department heads, team leads, and employees operate under human Founder authority.

## Runtime Architecture

- **Frontend**: React 19, TypeScript, Tailwind CSS v4, Recharts, Lucide icons.
- **Backend**: Node.js + Express (`server.ts`) with REST API routes, Zod validation, `express-rate-limit`, and WebSocket (`/ws`) room-based live updates.
- **Database**: Cloud SQL for PostgreSQL managed via Drizzle ORM (`src/db/schema.ts`, 20 normalized relational tables with foreign keys and indexes).
- **Authentication**: Firebase Authentication (Google Sign-In) with cryptographic server-side ID token verification (`firebase-admin`) and per-company founder ownership checks.
- **AI Multi-Agent Engine**: Server-side `@google/genai` SDK calling the Gemini Interactions API (`gemini-helium`) with role-specific system prompts, structured JSON schemas, scoped Knowledge Base retrieval, bounded retries, timeouts, and execution logging.

> **Environment Note**: This hosted environment runs a Node.js/TypeScript full-stack server with Cloud SQL PostgreSQL and Firebase Auth rather than Python/FastAPI, Redis, or Docker. All organizational modules, relational database persistence, multi-agent orchestration workflows, WebSocket live updates, and Gemini AI capabilities are implemented directly in this stack.

## Key Modules

1. **Overview** — Real-time metrics, department staffing/task charts, sales pipeline chart, founder approval queue, CEO announcements, and activity feed.
2. **My Company & Knowledge Base** — Founding charter, workflow pause/resume toggle, CEO strategic plan generator, and shared Knowledge Base vault.
3. **Organization Chart** — Interactive hierarchy (`Founder → CEO → Executive Heads → Team Leads → AI Employees`) with role & system prompt inspection.
4. **Departments** — 11 standard departments plus CEO-recommended industry-specific departments and department creation.
5. **AI Employees** — Searchable directory, role onboarding, and activate/deactivate controls.
6. **Meetings** — Live Board, Department, Cross-Department, and Emergency meetings with multi-agent Gemini rounds, founder directives, and saved meeting minutes.
7. **Communication Center** — Searchable structured interdepartmental message log with hop-count loop guard.
8. **Tasks & Workflows** — Task creation, status filtering, Gemini agent execution, and review approvals.
9. **Projects** — Cross-functional project portfolio tracking.
10. **Product Development Studio** — 5-stage sequential pipeline (`PM → Architect → Developer → QA → Security Review`) producing stored artifacts. Generated code and test plans are marked as unexecuted and are never run automatically.
11. **Sales CRM** — Clearly labeled demo leads, stage pipeline management, and AI outreach drafting routed through Founder approval.
12. **Marketing** — Campaign planning with AI-generated copy and SEO keyword recommendations.
13. **Human Resources** — Virtual AI workforce staffing plans, recruitment simulations, onboarding, and reviews.
14. **Finance** — Department budgets, forecasts, and expense records explicitly distinguishing `actual`, `estimated`, and `simulated` figures.
15. **Customer Support** — Ticket management with Knowledge Base–grounded draft responses and escalation controls.
16. **Company Reports** — Generate and export 8 types of executive reports as Markdown.
17. **Activity Logs** — Immutable company audit trail and AI agent execution telemetry.
18. **Settings** — Dark/light theme toggle, workflow pause/resume, multi-company creation, and account sign-out.

## Security & Governance Safeguards

- `GEMINI_API_KEY` stays strictly on the server and is never exposed in browser code.
- Every API route (except `/api/health`) requires a verified Firebase ID token and checks company ownership.
- Inputs are validated with Zod and queries use parameterized Drizzle ORM operations.
- External outreach, budgets, and major decisions require explicit Founder approval.
- Generated code artifacts are stored for inspection only and never executed automatically.
- Demo sales leads and simulated financial figures are explicitly labeled throughout the UI.

## Scripts

- `npm run dev` — Start Express + Vite dev server on port 3000.
- `npm run build` — Build production frontend bundle (`dist/`).
- `npm run lint` — Run TypeScript typechecking (`tsc --noEmit`).
- `npm start` — Run server (`tsx server.ts`).

# AutoCompany — Vercel & Firebase Production Deployment Guide

AutoCompany is an autonomous AI organization platform built with **React 19 + Vite 8 + Tailwind CSS v4**, **Firebase Authentication**, **Cloud Firestore** (named database), and **Vercel-compatible serverless API functions** (`/api/*`).

> **Zero mandatory paid infrastructure:** No Docker, Ollama, Redis, external sandbox providers, or external database servers are required to deploy the frontend, Firebase persistence, and serverless API layer to Vercel.

---

## 1. Connected Firebase Project (Reuse Existing)

Do **not** create a new Firebase project. AutoCompany reuses the provisioned project:

- **Project ID:** `reflected-spider-73zd3`
- **Auth Domain:** `reflected-spider-73zd3.firebaseapp.com`
- **Firestore Database ID:** `ai-studio-autocompany-70f6a7f5-b92b-4a49-a075-ff4a3baef326`
- **Security Rules:** `firestore.rules` (hardened, ESLint-verified, deployed)
- **Indexes:** `firestore.indexes.json`

---

## 2. Deploy to Vercel via GitHub

1. Push this repository to a **private or public GitHub repository** (`.env*`, `node_modules/`, `dist/`, `.vercel/`, and `workspace/` are already excluded via `.gitignore`).
2. Open [https://vercel.com/new](https://vercel.com/new) and import the GitHub repository.
3. Verify the auto-detected settings (also defined in `vercel.json`):
   - **Framework Preset:** `Vite`
   - **Install Command:** `npm install`
   - **Build Command:** `npm run build`
   - **Output Directory:** `dist`
4. Add environment variables from `.env.example` (see table below).
5. Click **Deploy** and note your exact production hostname (for example `autocompany-xxx.vercel.app`).

---

## 3. Environment Variables

### Public Firebase Web Config (`VITE_*`, safe for browser)
Defaults fall back to `firebase-applet-config.json` when omitted, or override explicitly in Vercel:

- `VITE_FIREBASE_API_KEY`
- `VITE_FIREBASE_AUTH_DOMAIN`
- `VITE_FIREBASE_PROJECT_ID`
- `VITE_FIREBASE_STORAGE_BUCKET`
- `VITE_FIREBASE_MESSAGING_SENDER_ID`
- `VITE_FIREBASE_APP_ID`
- `VITE_FIREBASE_FIRESTORE_DATABASE_ID`
- `VITE_ENABLE_LOCAL_WS` — set to `false` on Vercel (Firestore `onSnapshot` handles real-time updates)

### Server-Side Private Config (Vercel Functions ONLY — never prefix with `VITE_`)
- `FIREBASE_PROJECT_ID` — set to `reflected-spider-73zd3` (used by `verifyIdToken`; no IAM key needed)
- `GEMINI_API_KEY` *(optional)* — **Google AI Studio managed keys do NOT transfer automatically to Vercel.** Without it, Firebase/Firestore dashboards and artifact exports stay operational and AI step endpoints honestly return `503 AI_NOT_CONFIGURED` with zero simulated responses.
- `GEMINI_MODEL` *(optional)* — defaults to `gemini-helium`

---

## 4. Authorize Your Vercel Domain in Firebase (Fixes `auth/unauthorized-domain`)

Immediately after deploying to Vercel:

1. Copy your exact Vercel hostname (e.g., `your-app.vercel.app`, **without** `https://`).
2. Open: `https://console.firebase.google.com/project/reflected-spider-73zd3/authentication/settings`
3. Under **Authorized domains**, click **Add domain**, paste the exact Vercel hostname, and click **Add**.
4. Preserve all existing authorized domains (including AI Studio preview hosts).
5. Refresh your Vercel URL and sign in with Google.

---

## 5. Serverless API Endpoints (`/api/*`)

| Endpoint | Auth | Purpose |
| --- | --- | --- |
| `GET /api/health` | Public | Non-sensitive readiness & capability status |
| `GET /api/capabilities` | Bearer ID token | Full Vercel runtime capability report |
| `GET/POST /api/auth/verify` | Bearer ID token | Server-side Firebase ID token verification |
| `POST /api/ai/probe` | Bearer ID token | Bounded Gemini structured JSON probe |
| `POST /api/ai/step` | Bearer ID token | Single bounded checkpointed AI workflow step |

---

## 6. Platform Capabilities & Honest Limitations

| Capability | Vercel Serverless | AI Studio Cloud Preview | Local Machine |
| --- | --- | --- | --- |
| Firebase Auth & Cloud Firestore | Yes | Yes | Yes |
| Real-time sync | Firestore `onSnapshot` | WebSocket + Firestore | WebSocket + Firestore |
| Server-side Gemini AI steps | Only if `GEMINI_API_KEY` set in Vercel | Yes (managed runtime) | Optional |
| Unattended background daemon | No (active-session pause/resume) | While container runs | Yes |
| Browser ZIP artifact export | Yes (`src/lib/browserZip.ts`) | Yes | Yes |
| Arbitrary nested app sandbox / Docker | No (export ZIP to run locally) | No | Yes (`docker compose`) |

---

## 7. Local Verification Commands

```bash
npm install
npm run lint     # TypeScript check (tsc --noEmit)
npm run build    # Production Vite build into dist/
```

For legacy Express + PostgreSQL + AI Studio dev mode:
```bash
npm run dev      # Runs server.ts with Vite middleware on port 3000
```

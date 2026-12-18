# AI Sales Expansion Engine — deployment readiness and plan

Status: **not deployed. Do not deploy until every gate in section 1 is met and the owner approves.**
This plan assumes a Linux VPS (the Hostinger VPS that already runs Aadrik Tracker and Adriva).
Items marked **[VPS: unknown]** depend on that server's actual configuration, which has not been inspected yet.

## 1. Gates before any deployment

| # | Gate | State |
|---|------|-------|
| 1 | VPS inspected (PostgreSQL exposure, Docker port mappings, UFW/iptables, existing services, free ports, reverse proxy) | **Blocked**: no access from the development machine |
| 2 | PostgreSQL not reachable from the internet (UFW **and** Docker's `DOCKER-USER` chain, since UFW does not filter Docker-published ports) | Blocked on gate 1 |
| 3 | No other copy of the old, published `sales_engine` password is valid anywhere (it was public in this repository until commit `11f4808`) | Unknown on the VPS |
| 4 | Account_Process repaired at the source, and the read-only reconciliation exits 0 | **Open**: exits 2 (receivables not verified) |
| 5 | All tests, typechecks, lint (0 errors), builds and contract checks pass | Met on the development machine |
| 6 | Production `.env` created on the server from `backend/.env.example` and validated (the backend refuses to start with weak/placeholder secrets) | To do on the server |
| 7 | A database backup taken and a restore tested | Backup taken on the dev machine; no restore drill yet; no automated backups |
| 8 | Owner decisions: public URL/domain, admin email, conversation retention, rate-limit store, negative adjustments (keep off) | Open |

## 2. Isolation from Aadrik Tracker and Adriva

The app must not share anything with the existing services:

- **Domain:** its own subdomain, e.g. `sales.<your-domain>` (owner to choose). Its own TLS certificate.
- **Reverse proxy:** its own server block in the existing proxy (nginx/Caddy/Traefik **[VPS: unknown]**). Existing server blocks are not edited. Validate the config (`nginx -t`) before reloading. A reload, not a restart, keeps existing connections.
- **Processes:** its own system user (e.g. `aisales`), its own service units (`aisales-api`, `aisales-web`) or its own Docker Compose project name. Nothing is installed globally that the other apps use.
- **Ports:** API and web bind to `127.0.0.1` only, on ports not used by the other apps (check with `ss -ltnp` first). Only the proxy is public.
- **Database:** its own database **and** its own login role. If it shares the PostgreSQL server with the other apps, it gets no rights on their databases and they get none on its database. Prefer two roles:
  - `aisales_owner`: owns the schema; used only to run `prisma migrate deploy`.
  - `aisales_app`: `CONNECT` plus `SELECT/INSERT/UPDATE/DELETE` on the app's tables only. Used by the running app. It cannot drop tables.
  (Today, on the development machine, the app's login owns the database and every table and can create databases.)
- **Secrets:** a separate `.env` readable only by the service user (`chmod 600`). New `JWT_SECRET` and `CREDENTIAL_ENCRYPTION_KEY` are generated on the server; development values are never copied.
- **FMS:** the same read-only Apps Script URLs. The app only sends GET requests (enforced by `tests/security/no-sheet-writes.test.ts`).

## 3. Production configuration (backend `.env` on the server)

| Variable | Production value |
|---|---|
| `NODE_ENV` | `production` (required for the compiled build) |
| `DATABASE_URL` | the `aisales_app` role on `127.0.0.1` / the Docker network only |
| `JWT_SECRET` | ≥ 32 random characters (`openssl rand -base64 48`) |
| `CORS_ORIGIN` | `https://sales.<your-domain>` exactly |
| `PORT` | a free local port, e.g. `4100` **[VPS: unknown]** |
| `AI_PROVIDER` | `mock` |
| `EXTERNAL_AI_DATA_APPROVED` | `false` (no business data to external AI until the owner approves) |
| `FMS_API_URL` / `FMS_PAGED_API_URL` | the existing read-only Apps Script URLs |
| `FMS_AUTO_SYNC_ENABLED` | `true` only after the first manual sync is verified |
| `FMS_NEGATIVE_ADJUSTMENTS_ENABLED` | `false` (see `docs/negative-adjustments.md`) |

Frontend build: `NEXT_PUBLIC_API_URL=https://sales.<your-domain>/api` (baked in at build time). Serving the API under the same origin (`/api` proxied to the backend) keeps the `sameSite=lax`, `secure`, `httpOnly` session cookie first-party.

The backend sets `trust proxy` to 1 hop. Deploy behind exactly one proxy, or adjust it, so rate limits see the real client address.

## 4. Deployment steps (after approval)

1. On the server: `pg_dump -Fc` of the app's database (if one exists) → kept outside the release directory.
2. Check out the approved commit into a new release directory, e.g. `/srv/aisales/releases/<commit>`.
3. `pnpm install --frozen-lockfile`. Then `pnpm build` in `packages/shared`, `backend` and `frontend`.
4. `npx prisma migrate deploy` as `aisales_owner`. This applies only committed migrations; `migrate dev` and `db push` are never run in production. On the development database `prisma migrate status` reports 11 migrations, all applied.
5. Point the `current` symlink at the new release. Restart **only** `aisales-api` and `aisales-web`.
6. Health checks: `GET /health` → 200; log in; `/api/dashboard/overview` → 200; Business Assistant "total sales this financial year" answers; data-freshness answer shows the sync state.
7. Run the read-only contract script on the server: `npx tsx scripts/bi-assistant-contract.ts`.
8. Confirm Aadrik Tracker and Adriva still respond (their URLs, health endpoints) **[VPS: unknown]**.

## 5. Rollback

- **Code:** point `current` back to the previous release and restart only the two `aisales-*` services. The other apps are untouched.
- **Database:** every migration so far only adds tables and columns. Rolling back the code does not require rolling back the schema. If a migration ever has to be undone, restore the pre-deploy `pg_dump` into the app's own database only (`pg_restore --clean --if-exists -d <app db>`), never into a shared one.
- **Proxy:** remove or disable the new server block and reload the proxy. Existing sites are unaffected.

## 6. Backups

- No automated PostgreSQL backups exist on the development machine today.
- A one-off verified dump was taken on 2026-12-18 (`pg_dump -Fc`; `pg_restore --list` reads all 30 tables). It is stored outside the repository because it contains company data.
- **To do (owner):**
  - a daily `pg_dump -Fc`, kept for 14 days, copied off the server, and encrypted at rest;
  - a quarterly restore drill into a scratch database.

## 7. Known limitations at go-live

- **Receivables:** outstanding, overdue and bill-payment answers are unavailable while Account_Process returns no bill rows. They are shown as "unknown", never ₹0.
- **First load of comparable growth:** the first request after a restart reads the FMS sheet live (≈30 s on 2026-12-18). Later requests are served from the cache.
- **Rate limits:** login, setup, both assistants and the AI-generation endpoints are rate-limited. The limits are stored in memory: per process, and reset on restart. There is no global API limit.
- **Business Assistant:** ADMIN/MANAGER only; rule-based; no external AI.

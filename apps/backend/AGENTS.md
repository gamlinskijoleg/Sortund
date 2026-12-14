# Backend (NestJS + PostgreSQL)

- `synchronize` is off. Every entity change gets a new migration in `src/database/migrations/`, listed in
  `MIGRATIONS` in `src/database/migrations.ts`. Migrations run on startup, before the deploy health check
  that may roll the container back, so each one stays compatible with the previous release.
- New env variable: `src/config/env.validation.ts`, `.env.example` and `~/sortund/backend.env` on the
  server, or the deployed container fails validation.
- HTTP setup belongs in `configureAndListen` (`src/app.setup.ts`), shared by `main.ts` and the e2e tests.
- Ports: 3000 is the app API, public through Tailscale Funnel, and serves only the route prefixes in
  `src/common/http/public-surface.ts`: add a new controller the app needs there. 3001 serves the admin
  panel, admin API and Swagger, tailnet only.
- e2e tests (`pnpm --filter backend test:e2e`) need a Postgres: command and env in `README.md`, Deployment.

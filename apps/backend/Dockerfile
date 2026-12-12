# ─── Stage 1: Build ───────────────────────────────────────────────────────────
FROM node:26-alpine AS builder

WORKDIR /app

# Copy workspace manifests first (better layer caching)
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./

# Node 25+ no longer ships corepack: install it from npm (pinned), then let it install the pnpm
# version named in package.json "packageManager", so that version is set in one place only.
RUN npm install --global corepack@0.37.0 && corepack enable && corepack install
COPY tsconfig.base.json ./
COPY packages/eslint-config/package.json ./packages/eslint-config/
COPY packages/jest-config/package.json    ./packages/jest-config/
COPY packages/prettier-config/package.json ./packages/prettier-config/
COPY apps/backend/package.json ./apps/backend/

# Only the backend and the workspace packages it uses (devDeps needed to compile TypeScript).
# Without the filter the hoisted linker installs every importer in the lockfile, frontend included.
RUN pnpm install --frozen-lockfile --filter backend...

# Copy source
COPY packages/ ./packages/
COPY apps/backend/ ./apps/backend/

# Compile
WORKDIR /app/apps/backend
RUN pnpm run build && \
    test -f dist/src/main.js || (echo "ERROR: dist/src/main.js was not produced by the build!" && exit 1)

# Production dependencies of the backend alone, in a standalone node_modules.
# --legacy: the backend has no workspace packages among its runtime dependencies, nothing to inject.
WORKDIR /app
RUN pnpm --filter backend deploy --prod --legacy /out

# ─── Stage 2: Production ──────────────────────────────────────────────────────
FROM node:26-alpine AS runner

# Same layout as in the repository: dist/src next to public/
WORKDIR /app/apps/backend

COPY --from=builder /out/node_modules           ./node_modules
COPY --from=builder /out/package.json           ./package.json

# Compiled output (rootDir="./" means tsc outputs src/ → dist/src/)
COPY --from=builder /app/apps/backend/dist/src  ./dist/src
COPY --from=builder /app/apps/backend/public    ./public

EXPOSE 3000

CMD ["node", "dist/src/main"]

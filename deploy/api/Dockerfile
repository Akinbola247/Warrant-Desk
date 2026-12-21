# The Warrant Desk API, serving the web app on the same origin.
# Build from the repository root:  docker build -f deploy/api/Dockerfile .
FROM node:22-slim
RUN corepack enable && corepack prepare pnpm@12.4.1 --activate
WORKDIR /app

COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY apps/api/package.json apps/api/
COPY apps/web/package.json apps/web/
COPY packages/chain/package.json packages/chain/
COPY packages/sdk/package.json packages/sdk/
COPY packages/client/package.json packages/client/
COPY packages/server/package.json packages/server/
RUN pnpm install --frozen-lockfile --filter api... --filter web... --filter @warrant-desk/client... --filter @warrant-desk/server...

COPY deployments deployments
COPY packages packages
COPY apps/api apps/api
COPY apps/web apps/web
COPY scripts/pack-sdks.mjs scripts/
COPY LICENSE ./
# The deployment the web app talks to; the API's WD_NETWORK must match.
ARG WD_DEPLOYMENT=testnet
RUN VITE_WD_DEPLOYMENT=$WD_DEPLOYMENT pnpm --filter web exec vite build
# The SDKs outside developers install, served at /api/sdk.
RUN node scripts/pack-sdks.mjs

ENV NODE_ENV=production PORT=8080 WEB_DIST=/app/apps/web/dist SDK_DIST=/app/dist/sdk
WORKDIR /app/apps/api
EXPOSE 8080
USER node
CMD ["node_modules/.bin/tsx", "src/main.ts"]

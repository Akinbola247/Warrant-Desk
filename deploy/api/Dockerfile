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
RUN pnpm install --frozen-lockfile --filter api... --filter web...

COPY deployments deployments
COPY packages packages
COPY apps/api apps/api
COPY apps/web apps/web
# The deployment the web app talks to; the API's WD_NETWORK must match.
ARG WD_DEPLOYMENT=testnet
RUN VITE_WD_DEPLOYMENT=$WD_DEPLOYMENT pnpm --filter web exec vite build

ENV NODE_ENV=production PORT=8080 WEB_DIST=/app/apps/web/dist
WORKDIR /app/apps/api
EXPOSE 8080
USER node
CMD ["node_modules/.bin/tsx", "src/main.ts"]

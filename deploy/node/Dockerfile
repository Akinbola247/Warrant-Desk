# A Warrant Desk custodian node. Build from the repository root:
#   docker build -f deploy/node/Dockerfile .
FROM node:22-slim
RUN corepack enable && corepack prepare pnpm@12.4.1 --activate
WORKDIR /app

COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY apps/node/package.json apps/node/
COPY packages/chain/package.json packages/chain/
COPY packages/sdk/package.json packages/sdk/
RUN pnpm install --frozen-lockfile --filter custodian-node...

COPY deployments deployments
COPY packages packages
COPY apps/node apps/node

ENV NODE_ENV=production PORT=8090 DATA_DIR=/data
WORKDIR /app/apps/node
EXPOSE 8090
CMD ["node_modules/.bin/tsx", "src/main.ts"]

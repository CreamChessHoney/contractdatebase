FROM node:24-bookworm-slim AS base
RUN apt-get update \
 && apt-get install -y --no-install-recommends ca-certificates openssl \
 && rm -rf /var/lib/apt/lists/*
WORKDIR /app

FROM base AS dependencies
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY prisma.config.ts ./
COPY prisma ./prisma

FROM dependencies AS migrate
USER node
CMD ["./node_modules/.bin/prisma", "migrate", "deploy"]

FROM dependencies AS build
COPY tsconfig*.json nest-cli.json ./
COPY src ./src
RUN DATABASE_URL=mysql://build:build@localhost/build ./node_modules/.bin/prisma generate \
 && npm run build \
 && npm prune --omit=dev --ignore-scripts --no-audit --no-fund

FROM base AS api
ENV NODE_ENV=production
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
COPY package.json ./
USER node
EXPOSE 3000
CMD ["node","dist/main.js"]
